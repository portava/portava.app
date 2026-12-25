import React, { useState } from 'react';
import {
  View, Text, ScrollView, StyleSheet, Pressable, Modal, TextInput, ActivityIndicator, Linking, AppState,
} from 'react-native'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { FrontStatusBar } from '../../../src/components/ui/FrontStatusBar.tsx';
import {
  AlertTriangle, PhoneCall, Flag, UserX,
  StopCircle, DollarSign, Users, X,
} from 'lucide-react-native'; import { ArrowLeft } from '../../../src/components/icons/directional';
import { TravelButton, TravelCard } from '../../../src/components/primitives';
import { color, space, radius, type as t, icon, avatar, dot} from '../../../src/theme/tokens';
import {
  getMyRequests, reportBooking, endBookingEarly, feelUnsafe, confirmCashBalance,
  type AlertAbout, type BuddyBooking, bookingErrorCopy
} from '../../../src/services/rentABuddy';
import { describeSafetyBooking, hasBegun, isOfNow, pickSafetyBooking, rankSafetyBookings, whyNotEnded, type NamedBooking as Named, type SafetyChoice } from '../../../src/services/rentABuddySafetyBooking'; import { changeNotice } from '../../../src/services/rentABuddyBookingErrors'; import { answerWithin, READ_ANSWER_MS } from '../../../src/lib/answerWithin';
import { alertChanged, alertCount, alertStarted, useEmergencyAlerts } from '../../../src/components/rentabuddy/emergencyAlerts'; import { ANOTHER, DANGER, EmergencyStrip, NOT_SURE, askAfterEarlier, askOther, callForHelp, fromAnswer, loginEnded, sendAlert, waitingAlerts } from '../../../src/components/rentabuddy/SafetyAlertPanel'; import { currentAccountKey } from '../../../src/services/observedOwnerSnapshot';
import { showClock } from '../../../src/lib/meetupTime.ts'; import { Alert, sessionIn } from '../../../src/components/rentabuddy/emergencyCall'; import { tr, fullStop, joinSentences, sentenceGap } from '../../../src/i18n/index.ts';

const REPORT_AGAIN = tr('buddyHost.portavaDidNotAnswerSoReportMay2');

/** An alert names the booking of now. A person in danger waits this long for it, all reads together; then the alert goes out without it. */
const EMERGENCY_LOOK_UP_MS = 1_500;
const FROM_HERE = 'Emergency button pressed from Safety Tools.'; // i18n-ignore: the safety team reads it
/** How long a booking that was read is taken for the booking of now, and how often it is read while the screen is in front. */
const BOOKING_RECENT_MS = 2 * 60_000, READ_AGAIN_MS = 60_000;
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}${fullStop()}`; const openBooking = (b: Named) => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: b.booking.id } });
const choice = (b: Named) => `${sentence(describeSafetyBooking(b))}${b.booking.startTime ? `${sentenceGap()}${tr('buddyHost.bookedFor', { storedClock: showClock(b.booking.startTime, 'numeric') })}` : ''}`;
type Found = SafetyChoice<BuddyBooking>;
/** Nothing is asked only about this one: the rule is certain, and the session took place. */
const sure = (b: Found) => b.certain && hasBegun(b);
/** Another booking to choose, and what is done with it. */
type Choosing = { title: string; about: string; confirm: string; list: Named[]; go: (chosen: Named) => void };
/** The same choice in dialogs, one booking after the other, for when the screen with the sheet is gone. */
function chooseInDialogs(c: Choosing, [b, ...rest]: Named[] = c.list): void {
  Alert.alert(c.title, joinSentences(c.about, sentence(describeSafetyBooking(b!))), [
    { text: tr('common.cancel'), style: 'cancel' }, ...(rest.length ? [{ text: tr('buddyHost.anotherOne'), onPress: () => chooseInDialogs(c, rest) }] : []), { text: c.confirm, onPress: () => c.go(b!) },
  ]);
}
/** What the person was shown when they opened an action. It is sent about exactly that, whatever is read meanwhile. */
type Shown = { found: Found | null | undefined; account: string | undefined };

const REPORT_REASONS = { // what is sent to the safety team: what the person reads
  'Harassment or disrespectful behaviour': tr('buddyHost.reasonHarassment'),
  'Requested adult or romantic services': tr('buddyHost.reasonAdultServices'),
  'Brought unapproved extra guests': tr('buddyHost.reasonExtraGuests'),
  'Refused to pay agreed amount': tr('buddyHost.reasonRefusedToPay'),
  'Made me feel unsafe': tr('buddyHost.reasonMadeMeFeelUnsafe'),
  'Did not follow agreed plan': tr('buddyHost.reasonNotAgreedPlan'),
  Other: tr('buddyHost.reasonOther'),
};

const END_REASONS = {
  'I feel unsafe': tr('buddyHost.iFeelUnsafe'),
  'Traveller is being disrespectful': tr('buddyHost.reasonDisrespectful'),
  'Traveller requested inappropriate services': tr('buddyHost.reasonInappropriateServices'),
  'Health or personal emergency': tr('buddyHost.reasonHealthEmergency'),
  'Traveller no-showed': tr('buddyHost.reasonNoShow'),
  Other: tr('buddyHost.reasonOther'),
};

function ReasonSheet({
  visible,
  title,
  about,
  sub,
  reasons,
  confirmLabel,
  confirmVariant,
  onClose,
  onConfirm,
  plain,
}: {
  visible: boolean;
  title: string;
  /** The person and the date it is about. */
  about: string;
  sub: string;
  reasons: Record<string, string>;
  confirmLabel: string;
  confirmVariant: 'primary' | 'secondary';
  onClose: () => void;
  onConfirm: (reason: string, detail: string) => void;
  /** Only the choice, without words of the person. */
  plain?: boolean;
}) {
  const [reason, setReason] = useState('');
  const [detail, setDetail] = useState('');
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}><ClockRoom sheet />
      <View style={[modal.wrap, { paddingBottom: insets.bottom + space.lg }]}>
        <View style={modal.header}>
          <Text style={modal.title}>{title}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
            <X size={20} color={color.mute} />
          </Pressable>
        </View>
        <FormScrollView sheetTop={insets.top} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets showsVerticalScrollIndicator={false}>
          <Text style={modal.about}>{about}</Text>
          <Text style={modal.sub}>{sub}</Text>
          {Object.entries(reasons).map(([r, shown]) => (
            <Pressable
              key={r}
              style={[modal.option, reason === r && modal.optionActive]}
              onPress={() => setReason(r)}
            >
              <View style={[modal.radio, reason === r && modal.radioOn]}>
                {reason === r && <View style={modal.radioDot} />}
              </View>
              <Text style={[modal.optionText, reason === r && modal.optionTextActive]}>{shown}</Text>
            </Pressable>
          ))}
          {!plain && <TextInput
            style={modal.input}
            value={detail}
            onChangeText={setDetail}
            placeholder={tr('buddyHost.addAnyAdditionalDetailsOptional')}
            placeholderTextColor={color.mute}
            multiline
          />}
          <TravelButton
            label={confirmLabel}
            variant={reason ? confirmVariant : 'ghost'}
            onPress={() => reason && onConfirm(reason, detail)}
            full
          />
        </FormScrollView>
      </View>
    </Modal>
  );
}

function SafetyActionButton({
  icon: Icon,
  label,
  sub,
  accent,
  onPress,
  large,
  disabled,
}: {
  icon: any;
  label: string;
  sub: string;
  accent?: string;
  onPress: () => void;
  large?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      style={({ pressed }) => [sab.wrap, large && sab.large, pressed && { opacity: 0.85 }, disabled && { opacity: 0.5 }]}
      onPress={onPress}
      disabled={disabled}
      accessibilityState={{ disabled: !!disabled }}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <View style={[sab.iconWrap, large && sab.iconLarge, { backgroundColor: (accent ?? color.signal) + '22' }]}>
        <Icon size={large ? 26 : 20} color={accent ?? color.signal} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[sab.label, large && sab.labelLarge]}>{label}</Text>
        <Text style={sab.sub}>{sub}</Text>
      </View>
    </Pressable>
  );
}

export default function BuddySafetyTools() {
  const insets = useSafeAreaInsets();
  const [reportOpen, setReportOpen] = useState<Shown | null>(null);
  const [endOpen, setEndOpen] = useState<Shown | null>(null);
  const [choosing, setChoosing] = useState<Choosing | null>(null);

  // Which booking these tools are about is told by pickSafetyBooking, the one rule for it. The list is read when the
  // screen or the app comes to the front and every minute while they are, because the screen can stay open until the next booking.
  const active = React.useRef<Promise<Found | null | undefined> | null>(null);
  const lastRead = React.useRef<{ bookings: BuddyBooking[]; nr: number; at: number; account: string | undefined } | null>(null), reads = React.useRef(0);
  const [, drawAgain] = React.useReducer((n: number) => n + 1, 0);
  /** The booking of now. Null: there is none. Undefined: not known, or read too long ago or for another account. */
  const bookingNow = (): Found | null | undefined => {
    const read = lastRead.current, age = Date.now() - (read?.at ?? NaN);
    return read?.account === currentAccountKey() && age >= 0 && age < BOOKING_RECENT_MS ? pickSafetyBooking(read?.bookings ?? [], Date.now()) : undefined;
  };
  const idOf = (b: Found | null | undefined) => (b ? b.booking.id : b); // which alerts are about it
  /** The bookings the person can choose instead of `than`, the most plausible first. */
  const others = (than?: Named | null): Named[] => {
    const read = lastRead.current;
    return read?.account === currentAccountKey() ? rankSafetyBookings(read?.bookings ?? [], Date.now()).filter((b) => b.booking.id !== than?.booking.id) : [];
  };
  // undefined: the bookings could not be read, which is not "no booking".
  const readActive = React.useCallback(() => {
    const nr = reads.current += 1, at = Date.now(), account = currentAccountKey(); // of the question: the answer can wait while the app sleeps
    const read = getMyRequests().then((res) => {
      if (!res.ok || !Array.isArray(res.data?.requests)) return undefined;
      const found = pickSafetyBooking(res.data.requests, Date.now());
      if (!lastRead.current || lastRead.current.nr < nr) { lastRead.current = { bookings: res.data.requests, nr, at, account }; if (inFront.current && account === currentAccountKey()) sessionIn((found?.booking ?? res.data.requests[0])?.country, !!found && isOfNow(found.kind)); }
      return found;
    }).catch(() => undefined);
    drawAgain(); // what was read before may be too old by now
    void read.then(drawAgain);
    active.current = read;
    return read;
  }, []);
  const inFront = React.useRef(false);
  useFocusEffect(React.useCallback(() => {
    inFront.current = true; void readActive();
    const timer = setInterval(() => { if (!['background', 'inactive'].includes(AppState.currentState)) void readActive(); }, READ_AGAIN_MS);
    const front = AppState.addEventListener('change', (state) => { if (state === 'active') void readActive(); });
    return () => { inFront.current = false; clearInterval(timer); front.remove(); };
  }, [readActive]));

  /** The booking of now, at once when it was read a moment ago and is `enough`, else from the read before or a new one, within `ms`. Null: there is none. Undefined: not known. */
  function lookUpBooking(ms: number, enough: (b: Found) => boolean = () => true): Promise<Found | null | undefined> {
    const before = active.current; // may hang: nobody waits for it alone
    return answerWithin(ms, () => new Promise<Found | null | undefined>((done) => {
      const ifKnown = () => { const b = bookingNow(); if (b && enough(b)) done(b); };
      ifKnown();
      void before?.then(ifKnown);
      void readActive().then(async (b) => { if (b === undefined) await before; done(b === undefined ? bookingNow() || undefined : b); });
    }), undefined);
  }

  const [working, setWorking] = useState<string | null>(null);
  const workLock = React.useRef(false);
  /** One action at a time, with `text` on screen while it looks up the booking and is sent. */
  async function during(text: string, work: () => Promise<void>) {
    if (workLock.current) return;
    workLock.current = true;
    setWorking(text);
    try { await work(); } finally { workLock.current = false; setWorking(null); }
  }

  /** For a report, an end and a cash flag. One that is not certain is read again: it may be by now. */
  async function requireBooking(): Promise<Found | null> {
    const found = (await lookUpBooking(READ_ANSWER_MS, sure)) ?? (bookingNow() || undefined);
    if (found) return found;
    if (lastRead.current && bookingNow() === null) {
      Alert.alert(
        tr('buddyHost.noActiveBooking'),
        tr('buddyHost.nothingSentWeFoundNoRunningSession'),
      );
    } else {
      Alert.alert(
        tr('buddyHost.couldNotLoadBooking'),
        tr('buddyHost.nothingSentPleaseTryAgainOpenBooking', { danger: DANGER }),
      );
    }
    return null;
  }

  const showNow = (): Shown => ({ found: bookingNow(), account: currentAccountKey() });
  const aboutShown = ({ found }: Shown) => (found ? tr('buddyHost.itIsAbout', { safetyBooking: describeSafetyBooking(found) }) : tr('buddyHost.weLookUpWhichBookingAboutAsk'));
  const chooseAnother = (c: Choosing) => { if (inFront.current) setChoosing(c); else chooseInDialogs(c); };
  /** Asks about one booking by its person and its date, and offers the others. */
  function askWhich(title: string, found: Named, [no, yes]: [string, string], list: Named[], go: (which: Named) => void) {
    Alert.alert(title, `${sentence(describeSafetyBooking(found))}${hasBegun(found) ? '' : `\n\n${tr('buddyHost.portavaHasNoStartSession')}`}`, [
      { text: no, style: 'cancel' },
      ...(list.length ? [{ text: tr('buddyHost.chooseAnotherOne'), onPress: () => chooseAnother({ title: tr('buddyHost.whichBookingAbout'), about: tr('buddyHost.nothingHasBeenSentYet'), confirm: yes, list, go }) }] : []),
      { text: yes, onPress: () => go(found) },
    ]);
  }
  /** Sends about a session that is certain and that the person has read the name and the date of. Anything else is asked first. */
  function sendAbout(shown: Shown, text: string, send: (found: Named) => Promise<void>): Promise<void> {
    return during(text, async () => {
      const known = shown.account === currentAccountKey() ? shown.found : undefined;
      const found = known && sure(known) ? known : await requireBooking();
      if (!found) return;
      if (sure(found) && found.booking.id === known?.booking.id) { await send(found); return; }
      askWhich(tr('buddyHost.isRightBooking'), found, [tr('buddyHost.noSendNothing'), tr('buddyHost.yesSendIt')], others(found), (which) => { void during(text, () => send(which)); });
    });
  }

  const handleReport = (reason: string, detail: string) => { setReportOpen(null); return sendAbout(reportOpen ?? showNow(), tr('buddyHost.sendingYourReport'), async (found) => {
    const account = currentAccountKey(), res = await reportBooking(found.booking.id, { reason, details: detail || undefined }); if (loginEnded(account)) return; // nothing of this is told to another account
    if (res.ok) {
      Alert.alert(tr('buddyHost.reportSubmitted'), tr('buddyHost.thankReportingOurSafetyTeamWillReview', { safetyBooking: describeSafetyBooking(found) }));
    } else {
      Alert.alert(...changeNotice(res, tr('buddyHost.couldNotSubmitReport'), tr('common.pleaseTryAgain'), REPORT_AGAIN));
    }
  }); };

  const leave = () => { if (inFront.current) router.back(); }; // not from another screen
  async function endNow(found: Named, reason: string, detail: string): Promise<void> {
    if (!hasBegun(found)) { // nothing to end: it is cancelled on its own page
      const { title, text, cancel } = whyNotEnded(found.booking.status);
      Alert.alert(title, joinSentences(sentence(describeSafetyBooking(found)), cancel ? tr('buddyHost.youCanCancelPage') : text, DANGER), [
        { text: tr('common.notNow'), style: 'cancel' },
        ...(others(found).some(hasBegun) ? [{ text: tr('buddyHost.endAnotherOne'), onPress: () => chooseAnother({ title: tr('buddyHost.whichSessionDoWantEnd'), about: tr('buddyHost.nothingHasBeenEndedYet'), confirm: tr('buddyHost.endThisSession'), list: others(found).filter(hasBegun), go: (which) => { void during(tr('buddyHost.endingTheBooking'), () => endNow(which, reason, detail)); } }) }] : []),
        { text: tr('buddyHost.openTheBooking'), onPress: () => openBooking(found) },
      ]);
      return;
    }
    const account = currentAccountKey(), res = await endBookingEarly(found.booking.id, detail ? `${reason}: ${detail}` : reason); if (loginEnded(account)) return;
    if (res.ok) {
      Alert.alert(
        tr('buddyHost.bookingEndedEarly'),
        found.booking.travelerName ? tr('buddyHost.yourSessionHasBeenEndedNoteRecorded', { travelerName: found.booking.travelerName }) : tr('buddyHost.theBookingHasBeenEndedNoteRecorded'),
        [{ text: tr('common.ok'), onPress: leave }],
      );
    } else if (res.error === 'invalid_transition') { const read = (await readActive()) !== undefined; if (loginEnded(account)) return; const { title, text, cancel } = whyNotEnded(read ? lastRead.current?.bookings.find((b) => b.id === found.booking.id)?.status ?? '' : undefined); // refused: read again, and say what is true
      Alert.alert(title, joinSentences(text, DANGER), [{ text: tr('common.ok') }, ...(cancel ? [{ text: tr('buddyHost.openTheBooking'), onPress: () => openBooking(found) }] : []), callForHelp]);
    } else if (res.error === 'report_not_stored' || res.error === 'exit_report_unconfirmed') { Alert.alert(res.error === 'exit_report_unconfirmed' ? tr('buddyHost.bookingEndedReportUnconfirmed') : tr('buddyHost.bookingEndedReportNotSent'), bookingErrorCopy(res.error), [{ text: tr('common.notNow'), style: 'cancel', onPress: leave }, { text: tr('buddyHost.sendItAgain'), onPress: () => { void during(tr('buddyHost.endingTheBooking'), () => endNow(found, reason, detail)); } }]); } else {
      Alert.alert(...changeNotice(res, tr('buddyHost.couldNotEndBooking'), tr('common.pleaseTryAgain'), tr('buddyHost.portavaDidNotAnswerSoBookingMay', { danger: DANGER })));
    }
  }
  const handleEndBooking = (reason: string, detail: string): Promise<void> => {
    const shown = endOpen ?? showNow();
    setEndOpen(null);
    return during(tr('buddyHost.endingTheBooking'), async () => {
      const known = shown.account === currentAccountKey() ? shown.found : undefined;
      const found = known && sure(known) ? known : await requireBooking();
      if (!found) return;
      if (!hasBegun(found) || (sure(found) && found.booking.id === known?.booking.id)) { await endNow(found, reason, detail); return; }
      askWhich(tr('buddyHost.endThisSession2'), found, [tr('buddyHost.noDoNotEndIt'), tr('buddyHost.yesEndIt')], others(found).filter(hasBegun), (which) => { void during(tr('buddyHost.endingTheBooking'), () => endNow(which, reason, detail)); });
    });
  };

  function handleFlagUnpaidCash() {
    const shown = showNow();
    Alert.alert(
      tr('buddyHost.flagUnpaidCashBalance'),
      tr('buddyHost.thisMarksCashPaymentDisputed', { aboutShown: aboutShown(shown) }),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('buddyHost.flagIt'),
          style: 'destructive',
          onPress: () => sendAbout(shown, tr('buddyHost.flaggingTheUnpaidBalance'), async (found) => {
            const account = currentAccountKey(), res = await confirmCashBalance(found.booking.id, false); if (loginEnded(account)) return; void readActive(); // it is a dispute now, and still the session of now
            if (res.ok && res.data?.disputed === false) {
              Alert.alert(tr('buddyHost.savedButNoDisputeOpened'), tr('buddyHost.yourAnswerSavedDidNotOpenDispute'));
            } else if (res.ok) {
              Alert.alert(tr('buddyHost.flagged'), tr('buddyHost.theUnpaidBalanceNowMarkedDisputedAbout', { safetyBooking: describeSafetyBooking(found) }));
            } else {
              Alert.alert(...changeNotice(res, tr('buddyHost.couldNotFlag'), tr('common.pleaseTryAgain'), tr('buddyHost.portavaDidNotAnswerSoMayMay3')));
            }
          }),
        },
      ],
    );
  }

  function handleFlagExtraGuest() {
    const shown = showNow();
    Alert.alert(
      tr('buddyHost.flagUnapprovedExtraGuest'),
      tr('buddyHost.thisFilesReportUnapprovedGuestPresent', { aboutShown: aboutShown(shown) }),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('buddyHost.flagIt'),
          onPress: () => sendAbout(shown, tr('buddyHost.reportingTheExtraGuest'), async (found) => {
            const account = currentAccountKey(), res = await reportBooking(found.booking.id, { reason: 'Unapproved extra guest', details: 'Flagged from Safety Tools.' }); if (loginEnded(account)) return; // i18n-ignore: the safety team reads both
            if (res.ok) {
              Alert.alert(tr('buddyHost.flagged'), tr('buddyHost.theUnapprovedGuestHasBeenReportedAbout', { safetyBooking: describeSafetyBooking(found) }));
            } else {
              Alert.alert(...changeNotice(res, tr('buddyHost.couldNotFlag'), tr('common.pleaseTryAgain'), REPORT_AGAIN));
            }
          }),
        },
      ],
    );
  }

  function handleContactSupport() {
    // Honest routing — there is no ticket system yet, so don't pretend one exists.
    Alert.alert(
      tr('buddyHost.contactSupport2'),
      tr('buddyHost.forBookingProblemsUseReportTraveller'),
      [{ text: tr('common.ok') }],
    );
  }

  // What is known about the alerts is kept outside this screen, so leaving it and coming back forgets nothing.
  const bookingId = idOf(bookingNow()), sending = useEmergencyAlerts(bookingId).some((a) => a.state === 'sending');
  /** An alert names no booking of a later time by itself: that traveller has not met the person yet. */
  const nameable = <T extends Found | null | undefined>(b: T): T | null => (b?.kind === 'next' ? null : b);
  const notMet = (b: Found | null | undefined) => (b?.kind === 'next' ? `${sentenceGap()}${sentence(describeSafetyBooking(b))}` : '');

  /** What the person can choose when an alert is not certain: the bookings the server named as plausible, and those this phone has read by now. */
  function toChoose(about: AlertAbout | undefined, named: Found | undefined): Named[] {
    if (about ? about.certain : named?.certain) return [];
    const than = about ? about.bookingId : named?.booking.id, plausible = (about?.others ?? []).map(fromAnswer);
    return [...plausible, ...others().filter((b) => b.booking.id !== than && !plausible.some((p) => p.booking.id === b.booking.id))];
  }
  /** The person says which booking it is. The first alert has gone out already; this one names what was chosen. */
  function chooseForAlert(list: Named[]): void {
    if (!inFront.current) { askOther(list); return; } // the answer can come after the person left: the list of this screen would not be seen
    setChoosing({
      title: tr('buddyHost.whichBookingAbout'), about: tr('buddyHost.yourAlertHasBeenSentWeSend'), confirm: tr('buddyHost.sendIt'), list,
      go: (which) => {
        const alert = alertStarted(tr('buddyHost.sendingAlertOurSafetyTeam'));
        alertChanged(alert.id, { bookingId: which.booking.id });
        void sendAlert(alert, () => feelUnsafe(which.booking.id), { chosen: true, otherwise: tr('buddyHost.itNames3', { safetyBooking: describeSafetyBooking(which) }) });
      },
    });
  }

  async function notifySafetyTeam() {
    const alert = alertStarted(bookingNow() ? tr('buddyHost.sendingAlertOurSafetyTeam') : tr('buddyHost.checkingBookingThenSendingAlert'));
    let goNow!: () => void;
    const hurry = new Promise<undefined>((go) => { goNow = () => go(undefined); });
    waitingAlerts.add(goNow);
    const leaving = AppState.addEventListener('change', (state) => { if (state !== 'active') goNow(); });
    const found = await Promise.race([lookUpBooking(EMERGENCY_LOOK_UP_MS), hurry]);
    waitingAlerts.delete(goNow); leaving.remove();
    // An alert that may name an earlier booking helps more than none. Nothing else is sent about a booking read long ago.
    const named = nameable(found ?? (found === undefined && lastRead.current?.account === alert.account ? pickSafetyBooking(lastRead.current?.bookings ?? [], Date.now()) : undefined)) ?? undefined;
    alertChanged(alert.id, { bookingId: named?.booking.id, text: tr('buddyHost.sendingAlertOurSafetyTeam') });
    // Without a booking the server looks for the session itself, and stores the alert with it or without.
    await sendAlert(alert, () => (named ? feelUnsafe(named.booking.id, FROM_HERE, true) : feelUnsafe(null, FROM_HERE)), {
      otherwise: named ? tr('buddyHost.itNames', { safetyBooking: describeSafetyBooking(named), value: found === undefined ? `${sentenceGap()}${tr('buddyHost.weCouldNotCheckBookingsJustNow')}` : named.certain ? '' : `${sentenceGap()}${NOT_SURE}` }) : (found === undefined ? tr('buddyHost.itNamesButNoBookingBecauseWe3') : tr('buddyHost.itNamesButNoBookingBecauseWe4')),
      after: (about) => (about.bookingId === null ? notMet(bookingNow()) : ''),
      another: (about) => { const list = toChoose(about, named); return list.length ? [{ text: ANOTHER, onPress: () => chooseForAlert(list) }] : []; }, // decided now that the answer is here
    });
  }

  function handleEmergency() {
    const now = bookingNow(), asked = alertCount(), name = nameable(now); // read now: what is drawn may be older
    Alert.ask(
      tr('buddyHost.emergency'),
      tr('buddyHost.ifImmediateDangerCallLocalEmergency', { value: (now === undefined || (now?.kind === 'running' && now.certain) ? '' : name ? `${tr('buddyHost.anAlertWouldName', { safetyBooking: describeSafetyBooking(name) })}${name.certain ? '' : `${sentenceGap()}${NOT_SURE}`}\n\n`
          : `${tr('buddyHost.weFoundNoSessionHere')}${notMet(now)}\n\n`), askAfterEarlier: askAfterEarlier(idOf(now)) }

),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        callForHelp,
        // Two quick presses open this twice: the second must not send again without saying so.
        { text: tr('buddyHost.notifySafetyTeam'), style: 'destructive', onPress: () => (asked === alertCount() ? notifySafetyTeam() : handleEmergency()) },
      ],
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <View style={[s.header, { paddingTop: insets.top + space.md }]}><FrontStatusBar style="light" />
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <ArrowLeft size={20} color={color.onInk} />
        </Pressable>
        <Text style={s.headerTitle}>{tr('buddyHost.safetyTools2')}</Text>
      </View>
      <EmergencyStrip bookingId={bookingId} />
      {working && (
        <View style={[strip.wrap, strip.row]} testID="safety-working">
          <ActivityIndicator color={color.signal} />
          <Text style={strip.text} accessibilityRole="alert" accessibilityLiveRegion="polite">{working}</Text>
        </View>
      )}

      <ScrollView
        contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + 48 }}
        showsVerticalScrollIndicator={false}
      >
        {/* Context note */}
        <TravelCard style={{ padding: space.lg, marginBottom: space.xl }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: space.md }}>
            <AlertTriangle size={20} color={color.warn} />
            <View style={{ flex: 1 }}>
              <Text style={s.noteTitle}>{tr('buddyHost.duringActiveBookings')}</Text>
              <Text style={s.noteBody}>
                {tr('buddyHost.theseToolsHereProtectUseThemWithout')
}
              </Text>
            </View>
          </View>
        </TravelCard>

        {/* Emergency button — always visible, most prominent */}
        <Pressable
          style={({ pressed }) => [emg.btn, pressed && { opacity: 0.85 }]}
          onPress={handleEmergency}
          accessibilityState={{ busy: sending }}
          accessibilityRole="button"
          accessibilityLabel={tr('buddyHost.emergencyButton')}
        >
          <PhoneCall size={24} color={color.onInk} />
          <View style={{ flexShrink: 1 }}>
            <Text style={emg.label}>{tr('buddyHost.emergency2')}</Text>
            <Text style={emg.sub}>{tr('buddyHost.tapIfImmediateDanger')}</Text>
          </View>
        </Pressable>

        {/* Primary safety actions */}
        <Text style={s.sectionTitle}>{tr('buddyHost.bookingSafety')}</Text>
        <View style={s.actionList}>
          <SafetyActionButton
            icon={StopCircle}
            label={tr('buddyHost.endBookingEarly')}
            sub={tr('buddyHost.stopCurrentBookingImmediatelyNoPenalty')}
            accent={color.signal}
            onPress={() => setEndOpen(showNow())} disabled={working !== null}
          />
          <SafetyActionButton
            icon={Flag}
            label={tr('buddyHost.reportTraveller')}
            sub={tr('buddyHost.reportInappropriateBehaviourPolicyViolations')}
            accent={color.signal}
            onPress={() => setReportOpen(showNow())} disabled={working !== null}
          />
        </View>

        {/* Financial safety */}
        <Text style={[s.sectionTitle, { marginTop: space.xl }]}>{tr('buddyHost.financialIssues')}</Text>
        <View style={s.actionList}>
          <SafetyActionButton
            icon={DollarSign}
            label={tr('buddyHost.flagUnpaidCashBalance')}
            sub={tr('buddyHost.travellerHasntPaidAgreedCashAmountMarks')}
            accent={color.warn}
            onPress={handleFlagUnpaidCash} disabled={working !== null}
          />
          <SafetyActionButton
            icon={Users}
            label={tr('buddyHost.flagUnapprovedExtraGuest')}
            sub={tr('buddyHost.travellerBroughtExtraPersonNotAgreed')}
            accent={color.warn}
            onPress={handleFlagExtraGuest} disabled={working !== null}
          />
        </View>

        {/* Support */}
        <Text style={[s.sectionTitle, { marginTop: space.xl }]}>{tr('buddyHost.getHelp')}</Text>
        <View style={s.actionList}>
          <SafetyActionButton
            icon={PhoneCall}
            label={tr('buddyHost.contactSupport')}
            sub={tr('buddyHost.howReachOurTeam')}
            accent={color.deep}
            onPress={handleContactSupport}
          />
        </View>

        {/* Policy reminder */}
        <TravelCard style={{ padding: space.lg, marginTop: space.xl }}>
          <Text style={s.policyTitle}>{tr('buddyHost.buddySafetyPolicy')}</Text>
          <Text style={s.policyBody}>
            {`• ${tr('buddyHost.youHaveRightEndAnyBookingMakes')}\n`}
            {`• ${tr('buddyHost.reportingTravellerDoesNotAffectBuddy')}\n`}
            {`• ${tr('buddyHost.unapprovedAdultRomanticServiceRequests')}\n`}
            {`• ${tr('buddyHost.safetyReportsGoOurSafetyTeam')}`}
          </Text>
        </TravelCard>
      </ScrollView>

      <ReasonSheet
        visible={reportOpen !== null}
        title={tr('buddyHost.reportTraveller')} about={reportOpen ? aboutShown(reportOpen) : ''}
        sub={tr('buddyHost.tellUsWhatHappenedReportConfidential')}
        reasons={REPORT_REASONS}
        confirmLabel={tr('buddyHost.submitReport')}
        confirmVariant="secondary"
        onClose={() => setReportOpen(null)}
        onConfirm={handleReport}
      />

      <ReasonSheet
        visible={endOpen !== null}
        title={tr('buddyHost.endBookingEarly')} about={endOpen ? aboutShown(endOpen) : ''}
        sub={tr('buddyHost.pleaseTellUsWhyYoureEndingBooking')}
        reasons={END_REASONS}
        confirmLabel={tr('buddyHost.endBookingNow')}
        confirmVariant="secondary"
        onClose={() => setEndOpen(null)}
        onConfirm={handleEndBooking}
      />

      {choosing && <ReasonSheet
        visible plain
        title={choosing.title} about={choosing.about}
        sub={tr('buddyHost.theseBookingsAboutNowOnesCome')}
        reasons={Object.fromEntries(choosing.list.map((b) => [choice(b), choice(b)]))}
        confirmLabel={choosing.confirm}
        confirmVariant="secondary"
        onClose={() => setChoosing(null)}
        onConfirm={(said) => { const which = choosing.list.find((b) => choice(b) === said); setChoosing(null); if (which) choosing.go(which); }}
      />}
    </View>
  );
}

const s = StyleSheet.create({
  header: {
    backgroundColor: color.ink, flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingBottom: space.lg,
  },
  headerTitle: { ...t.heading, color: color.onInk, flex: 1 },
  noteTitle: { ...t.bodyStrong, color: color.ink, marginBottom: 4 },
  noteBody: { ...t.small, color: color.mute, lineHeight: 18 },
  sectionTitle: { ...t.bodyStrong, color: color.ink, marginBottom: space.sm },
  actionList: { gap: space.sm },
  policyTitle: { ...t.bodyStrong, color: color.ink, marginBottom: space.sm },
  policyBody: { ...t.small, color: color.mute, lineHeight: 19 },
});

const strip = StyleSheet.create({
  wrap: { padding: space.lg, gap: space.md, backgroundColor: color.paperRaised, borderBottomWidth: 1, borderBottomColor: color.haze },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  text: { ...t.bodyStrong, color: color.ink, flex: 1 },
});

const emg = StyleSheet.create({
  btn: {
    flexDirection: 'row', alignItems: 'center', gap: space.lg,
    backgroundColor: '#C0392B', borderRadius: radius.md,
    padding: space.xl, marginBottom: space.xl,
  },
  label: { ...t.heading, color: color.onInk },
  sub: { ...t.small, color: 'rgba(255,255,255,0.8)', marginTop: 2 },
});

const sab = StyleSheet.create({
  wrap: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    padding: space.lg, borderWidth: 1, borderColor: color.haze,
  },
  large: { padding: space.xl },
  iconWrap: {
    width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  iconLarge: { width: avatar.s52, height: avatar.s52, borderRadius: avatar.s52 / 2 },
  label: { ...t.bodyStrong, color: color.ink },
  labelLarge: { fontSize: 17 },
  sub: { ...t.small, color: color.mute, lineHeight: 17, marginTop: 2 },
});

const modal = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: color.paper, padding: space.xl },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    marginBottom: space.md,
  },
  title: { ...t.heading, color: color.ink, flexShrink: 1 },
  about: { ...t.bodyStrong, color: color.ink, marginBottom: space.sm },
  sub: { ...t.body, color: color.mute, marginBottom: space.lg, lineHeight: 22 },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingVertical: space.md, borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  optionActive: {},
  optionText: { ...t.body, color: color.ink, flex: 1 },
  optionTextActive: { color: color.signal, fontWeight: '600' },
  radio: {
    width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2, borderWidth: 1.5,
    borderColor: color.haze, alignItems: 'center', justifyContent: 'center',
  },
  radioOn: { borderColor: color.signal },
  radioDot: { width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: color.signal },
  input: {
    borderWidth: 1.5, borderColor: color.haze, borderRadius: radius.md,
    padding: space.md, ...t.body, color: color.ink,
    height: 80, textAlignVertical: 'top', marginTop: space.lg, marginBottom: space.lg,
  },
});
