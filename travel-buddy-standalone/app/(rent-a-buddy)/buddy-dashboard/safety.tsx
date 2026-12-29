import React, { useEffect, useState } from 'react';
import {
  View, Text, ScrollView, StyleSheet, Pressable, Alert, TextInput, ActivityIndicator, Linking, AppState,
} from 'react-native'; import { Modal, DraftDismiss, DraftInput } from '../../../src/components/ui/Modal.tsx'; import { ClockRoom } from '../../../src/components/ui/ClockRoom.tsx'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { router, useFocusEffect } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context'; import { FrontStatusBar } from '../../../src/components/ui/FrontStatusBar.tsx';
import {
  ArrowLeft, AlertTriangle, PhoneCall, Flag, UserX,
  StopCircle, DollarSign, Users, X,
} from 'lucide-react-native';
import { TravelButton, TravelCard } from '../../../src/components/primitives';
import { color, space, radius, type as t, icon, avatar, dot} from '../../../src/theme/tokens';
import {
  getMyRequests, reportBooking, endBookingEarly, feelUnsafe, confirmCashBalance,
  type AlertAbout, type BuddyBooking, bookingErrorCopy
} from '../../../src/services/rentABuddy';
import { describeSafetyBooking, hasBegun, pickSafetyBooking, rankSafetyBookings, whoAndWhen, whyNotEnded, type NamedBooking as Named, type SafetyChoice } from '../../../src/services/rentABuddySafetyBooking'; import { changeNotice } from '../../../src/services/rentABuddyBookingErrors'; import { answerWithin, READ_ANSWER_MS } from '../../../src/lib/answerWithin';
import { alertChanged, alertCount, alertStarted, useEmergencyAlerts, whoIsThere } from '../../../src/components/rentabuddy/emergencyAlerts'; import { ANOTHER, DANGER, EmergencyStrip, NOT_SURE, askAfterEarlier, askOther, callForHelp, fromAnswer, loginEnded, sendAlert, waitingAlerts } from '../../../src/components/rentabuddy/SafetyAlertPanel'; import { currentAccountKey } from '../../../src/services/observedOwnerSnapshot';
import { showClock } from '../../../src/lib/meetupTime.ts';

const REPORT_AGAIN = 'Rumazi did not answer, so your report may or may not have arrived. If you send it again, our safety team may see it twice. That does no harm.';

/** An alert names the booking of now. A person in danger waits this long for it, all reads together; then the alert goes out without it. */
const EMERGENCY_LOOK_UP_MS = 1_500;
const FROM_HERE = 'Emergency button pressed from Safety Tools.';
/** How long a booking that was read is taken for the booking of now, and how often it is read while the screen is in front. */
const BOOKING_RECENT_MS = 2 * 60_000, READ_AGAIN_MS = 60_000;
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`; const openBooking = (b: Named) => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: b.booking.id } });
const choice = (b: Named) => `${sentence(describeSafetyBooking(b))}${b.booking.startTime ? ` Booked for ${showClock(b.booking.startTime, 'numeric')}.` : ''}`;
type Found = SafetyChoice<BuddyBooking>;
/** Nothing is asked only about this one: the rule is certain, and the session took place. */
const sure = (b: Named & { certain: boolean }) => b.certain && hasBegun(b);
/** Another booking to choose, and what is done with it. */
type Choosing = { title: string; about: string; confirm: string; list: Named[]; go: (chosen: Named) => void };
/** The same choice in dialogs, one booking after the other, for when the screen with the sheet is gone. */
function chooseInDialogs(c: Choosing, [b, ...rest]: Named[] = c.list): void {
  Alert.alert(c.title, `${c.about} ${sentence(describeSafetyBooking(b!))}`, [
    { text: 'Cancel', style: 'cancel' }, ...(rest.length ? [{ text: 'Another one', onPress: () => chooseInDialogs(c, rest) }] : []), { text: c.confirm, onPress: () => c.go(b!) },
  ]);
}
/** What the person was shown when they opened an action. It is sent about exactly that, whatever is read meanwhile. */
type Shown = { found: Named & { certain: boolean } | null | undefined; account: string | undefined; /** The person chose it, so nothing is asked about it. */ chosen?: true };
/** What a person wrote, and about which booking; none while that is not known. */
type Written = { about?: Named; reason: string; detail: string };
/** Texts about one booking in one form, each kept. The last reason is the chosen one; another one stands in words before its text. */
function together(all: Written[]): { reason: string; detail: string } {
  const reason = all.map((w) => w.reason).filter(Boolean).slice(-1)[0] ?? '';
  return { reason, detail: all.map((w) => [w.reason !== reason && w.reason, w.detail].filter(Boolean).join(': ')).filter(Boolean).join('\n') };
}
/** The old words are gone: emptied, both ends replaced, or down to one letter in one step, as when a person selects everything and types. */
function writtenAnew(before: string, next: string): boolean {
  if (!before) return false;
  const left = [...next].length;
  return (left <= 1 && [...before].length - left > 1) || (next[0] !== before[0] && next.slice(-1) !== before.slice(-1));
}
/** Goes on for the account that began it. Another one that signed in meanwhile does nothing with its words or its booking. */
const onlyFor = (account: string | undefined, go: (which: Named) => void) => (which: Named) => { if (whoIsThere(account) !== 'another') go(which); };

const REPORT_REASONS = [
  'Harassment or disrespectful behaviour',
  'Requested adult or romantic services',
  'Brought unapproved extra guests',
  'Refused to pay agreed amount',
  'Made me feel unsafe',
  'Did not follow agreed plan',
  'Other',
];

const END_REASONS = [
  'I feel unsafe',
  'Traveller is being disrespectful',
  'Traveller requested inappropriate services',
  'Health or personal emergency',
  'Traveller no-showed',
  'Other',
];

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
  sent = 0,
  named,
  sentAbout,
  onShow,
}: {
  visible: boolean;
  title: string;
  /** The person and the date it is about. */
  about: string;
  sub: string;
  reasons: string[];
  confirmLabel: string;
  confirmVariant: 'primary' | 'secondary';
  onClose: () => void;
  onConfirm: (reason: string, detail: string) => void;
  /** Only the choice, without words of the person. */
  plain?: boolean;
  /** How many were sent. What was sent is not there for the next one. */
  sent?: number;
  /** The booking it is about, once that is known. Words about one booking are never in the form about another: they are set aside, and lead back to their own form. */
  named?: Named | null;
  /** What the words were last sent about; a new one for each time. If that failed they are kept, and are about that booking, whichever the form named. */
  sentAbout?: Named;
  /** Opens the form about the booking of words that were set aside. */
  onShow?: (about: Named) => void;
}) {
  const [reason, setReason] = useState('');
  const [detail, setDetail] = useState('');
  const [picked, setPicked] = useState(false); // the reason was chosen since the form was last sent
  const insets = useSafeAreaInsets();
  /** The next time it may be about another person. What could not be sent stays, to try again. */
  const clear = () => { setReason(''); setDetail(''); setWhom(undefined); };
  useEffect(clear, [sent]);
  const [whom, setWhom] = useState<Named>(), [aside, setAside] = useState<Written[]>([]); // the booking the words are about; without words none
  const [old, setOld] = useState(''); // the words that were in the form when it was last sent about that booking
  useEffect(() => { if (sentAbout) { setWhom(sentAbout); setOld(detail); } }, [sentAbout]);
  const isNamed = (b?: Named) => b?.booking.id === named?.booking.id;
  if (named && (!isNamed(whom) || aside.some((w) => isNamed(w.about)))) { // while the booking is not known they stay
    const all = [...aside, { about: whom, reason, detail }], here = all.filter((w) => !w.about || isNamed(w.about));
    setAside(all.filter((w) => !here.includes(w) && (w.reason || w.detail)));
    const kept = together(here); setReason(kept.reason); setDetail(kept.detail); setWhom(named);
  }
  /** Once nothing of the old words is left, the new ones are about no booking yet, and the old reason goes with the old words. A reason that was sent without words keeps its booking, whatever is typed and removed after it. */
  const write = (next: string) => {
    if (whom && !named && old.trim() && writtenAnew(detail, next)) { setWhom(undefined); if (!picked) setReason(''); }
    setDetail(next);
  };
  const close = () => { clear(); onClose(); };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={close}><ClockRoom sheet />
      <View style={[modal.wrap, { paddingBottom: insets.bottom + space.lg }]}>
        <View style={modal.header}>
          <Text style={modal.title}>{title}</Text>
          <DraftDismiss accessibilityRole="button" accessibilityLabel="Close" onPress={close} hitSlop={12}>
            <X size={20} color={color.mute} />
          </DraftDismiss>
        </View>
        <FormScrollView sheetTop={insets.top} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets showsVerticalScrollIndicator={false}>
          <Text style={modal.about}>{about}</Text>
          <Text style={modal.sub}>{sub}</Text>
          {(whom || !(reason || detail)) && aside.map((w, i) => (
            <Pressable key={i} style={modal.aside} accessibilityRole="button" onPress={() => onShow?.(w.about!)}>
              <Text style={modal.asideText}>{`What you wrote about the booking ${whoAndWhen(w.about!.booking)} is still here. Open it`}</Text>
            </Pressable>
          ))}
          {reasons.map((r) => (
            <Pressable accessibilityRole="radio" accessibilityState={{ checked: reason === r }}
              key={r}
              style={[modal.option, reason === r && modal.optionActive]}
              onPress={() => { setReason(r); setPicked(true); }}
            >
              <View style={[modal.radio, reason === r && modal.radioOn]}>
                {reason === r && <View style={modal.radioDot} />}
              </View>
              <Text style={[modal.optionText, reason === r && modal.optionTextActive]}>{r}</Text>
            </Pressable>
          ))}
          {!plain && <DraftInput saved=""
            style={modal.input}
            value={detail}
            onChangeText={write}
            placeholder="Add any additional details (optional)…" accessibilityLabel="Additional details (optional)"
            placeholderTextColor={color.mute}
            multiline
          />}
          <TravelButton
            label={confirmLabel}
            variant={reason ? confirmVariant : 'ghost'}
            onPress={() => { if (reason) { setPicked(false); if (named) setOld(detail); onConfirm(reason, detail); } }}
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
      accessibilityLabel={label} accessibilityHint={sub}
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
  const [reportOpen, setReportOpen] = useState<Shown | null>(null), [reportsSent, setReportsSent] = useState(0), [reportAbout, setReportAbout] = useState<Named>();
  const [endOpen, setEndOpen] = useState<Shown | null>(null), [endsSent, setEndsSent] = useState(0), [endAbout, setEndAbout] = useState<Named>();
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
      if (!lastRead.current || lastRead.current.nr < nr) lastRead.current = { bookings: res.data.requests, nr, at, account };
      return pickSafetyBooking(res.data.requests, Date.now());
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
        'No active booking',
        'Nothing was sent. We found no running session, none that ended today and no booking to come. Open the booking itself to use its safety actions, or contact us from Settings.',
      );
    } else {
      Alert.alert(
        'Could not load your booking',
        `Nothing was sent. Please try again, or open the booking itself. ${DANGER}`,
      );
    }
    return null;
  }

  /** Whose words the forms hold: another login finds none, nor whom they were about. Signed out for a moment, the same person finds them again. */
  const [writer, setWriter] = useState<string>(), here = currentAccountKey();
  if (here?.startsWith('u:') && here !== writer) {
    setWriter(here);
    if (writer) { setReportAbout(undefined); setEndAbout(undefined); setChoosing(null); }
    const own = (open: Shown | null) => (whoIsThere(open?.account) === 'another' ? null : open); // the new login may have opened it itself
    setReportOpen(own); setEndOpen(own);
  }
  /** The buttons under a failure: the same once more, about the same booking, for the account that began it. */
  const orAgain = (account: string | undefined, text: string, send: () => Promise<void>, notNow?: () => void) => [
    { text: 'Not now', style: 'cancel' as const, onPress: notNow }, { text: 'Send it again', onPress: () => { if (!loginEnded(account)) void during(text, send); } },
  ];
  /** A form about a booking the person chose, as it was read last. */
  const showChosen = (b: Named): Shown => ({ found: { ...(others().find((o) => o.booking.id === b.booking.id) ?? b), certain: true }, account: currentAccountKey(), chosen: true });
  const showNow = (): Shown => ({ found: bookingNow(), account: currentAccountKey() });
  const aboutShown = ({ found }: Shown) => (found ? `It is about ${describeSafetyBooking(found)}.` : 'We look up which booking it is about and ask you before anything is sent.');
  const chooseAnother = (c: Choosing) => { if (inFront.current) setChoosing(c); else chooseInDialogs(c); };
  /** Asks about one booking by its person and its date, and offers the others. */
  function askWhich(title: string, found: Named, [no, yes]: [string, string], list: Named[], go: (which: Named) => void) {
    Alert.alert(title, `${sentence(describeSafetyBooking(found))}${hasBegun(found) ? '' : '\n\nRumazi has no start of this session.'}`, [
      { text: no, style: 'cancel' },
      ...(list.length ? [{ text: 'Choose another one', onPress: () => chooseAnother({ title: 'Which booking is it about?', about: 'Nothing has been sent yet.', confirm: yes, list, go }) }] : []),
      { text: yes, onPress: () => go(found) },
    ]);
  }
  /** Sends about a session that is certain and that the person has read the name and the date of. Anything else is asked first. */
  function sendAbout(shown: Shown, text: string, send: (found: Named) => Promise<void>): Promise<void> {
    return during(text, async () => {
      const known = shown.account === currentAccountKey() ? shown.found : undefined;
      if (known && shown.chosen) { await send(known); return; }
      const found = known && sure(known) ? known : await requireBooking();
      if (!found || whoIsThere(shown.account) === 'another') return;
      if (sure(found) && found.booking.id === known?.booking.id) { await send(found); return; }
      askWhich('Is this the right booking?', found, ['No, send nothing', 'Yes, send it'], others(found), onlyFor(shown.account, (which) => { void during(text, () => send(which)); }));
    });
  }

  const handleReport = (reason: string, detail: string) => { setReportOpen(null); return sendAbout(reportOpen ?? showNow(), 'Sending your report…', async function send(found: Named): Promise<void> { setReportAbout({ ...found });
    const account = currentAccountKey(), res = await reportBooking(found.booking.id, { reason, details: detail || undefined }); if (loginEnded(account)) return; // nothing of this is told to another account
    if (res.ok) {
      setReportsSent((n) => n + 1);
      Alert.alert('Report submitted', `Thank you for reporting. Our safety team will review it. It is about ${describeSafetyBooking(found)}.`);
    } else {
      Alert.alert(...changeNotice(res, 'Could not submit report', 'Please try again.', REPORT_AGAIN), orAgain(account, 'Sending your report…', () => send(found)));
    }
  }); };

  const leave = () => { if (inFront.current) router.back(); }; // not from another screen
  async function endNow(found: Named, reason: string, detail: string): Promise<void> {
    if (!hasBegun(found)) { // nothing to end: it is cancelled on its own page
      const { title, text, cancel } = whyNotEnded(found.booking.status);
      Alert.alert(title, `${sentence(describeSafetyBooking(found))} ${cancel ? 'You can cancel it on its page.' : text} ${DANGER}`, [
        { text: 'Not now', style: 'cancel' },
        ...(others(found).some(hasBegun) ? [{ text: 'End another one', onPress: () => chooseAnother({ title: 'Which session do you want to end?', about: 'Nothing has been ended yet.', confirm: 'End this session', list: others(found).filter(hasBegun), go: onlyFor(currentAccountKey(), (which) => { void during('Ending the booking…', () => endNow(which, reason, detail)); }) }) }] : []),
        { text: 'Open the booking', onPress: () => openBooking(found) },
      ]);
      return;
    }
    setEndAbout({ ...found });
    const account = currentAccountKey(), res = await endBookingEarly(found.booking.id, detail ? `${reason}: ${detail}` : reason); if (loginEnded(account)) return;
    if (res.ok) {
      setEndsSent((n) => n + 1);
      Alert.alert(
        'Booking ended early',
        `${found.booking.travelerName ? `Your session with ${found.booking.travelerName}` : 'The booking'} has been ended and your note recorded. No penalties apply when safety is the reason.`,
        [{ text: 'OK', onPress: leave }],
      );
    } else if (res.error === 'invalid_transition') { const read = (await readActive()) !== undefined; if (loginEnded(account)) return; const { title, text, cancel } = whyNotEnded(read ? lastRead.current?.bookings.find((b) => b.id === found.booking.id)?.status ?? '' : undefined); // refused: read again, and say what is true
      Alert.alert(title, `${text} ${DANGER}`, [{ text: 'OK' }, ...(cancel ? [{ text: 'Open the booking', onPress: () => openBooking(found) }] : []), callForHelp]);
    } else if (res.error === 'report_not_stored' || res.error === 'exit_report_unconfirmed') { Alert.alert(res.error === 'exit_report_unconfirmed' ? 'Booking ended, report unconfirmed' : 'Booking ended, report not sent', bookingErrorCopy(res.error), orAgain(account, 'Ending the booking…', () => endNow(found, reason, detail), leave)); } else {
      Alert.alert(...changeNotice(res, 'Could not end booking', 'Please try again.', `Rumazi did not answer, so the booking may or may not have ended. You can end it again. ${DANGER}`), orAgain(account, 'Ending the booking…', () => endNow(found, reason, detail)));
    }
  }
  const handleEndBooking = (reason: string, detail: string): Promise<void> => {
    const shown = endOpen ?? showNow();
    setEndOpen(null);
    return during('Ending the booking…', async () => {
      const known = shown.account === currentAccountKey() ? shown.found : undefined;
      if (known && shown.chosen) { await endNow(known, reason, detail); return; }
      const found = known && sure(known) ? known : await requireBooking();
      if (!found || whoIsThere(shown.account) === 'another') return;
      if (!hasBegun(found) || (sure(found) && found.booking.id === known?.booking.id)) { await endNow(found, reason, detail); return; }
      askWhich('End this session?', found, ['No, do not end it', 'Yes, end it'], others(found).filter(hasBegun), onlyFor(shown.account, (which) => { void during('Ending the booking…', () => endNow(which, reason, detail)); }));
    });
  };

  function handleFlagUnpaidCash() {
    const shown = showNow();
    Alert.alert(
      'Flag unpaid cash balance',
      `This marks the cash payment as disputed. ${aboutShown(shown)}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Flag it',
          style: 'destructive',
          onPress: () => sendAbout(shown, 'Flagging the unpaid balance…', async (found) => {
            const account = currentAccountKey(), res = await confirmCashBalance(found.booking.id, false); if (loginEnded(account)) return; void readActive(); // it is a dispute now, and still the session of now
            if (res.ok && res.data?.disputed === false) {
              Alert.alert('Saved, but no dispute opened', 'Your answer is saved. It did not open a dispute. Open the booking to see its status.');
            } else if (res.ok) {
              Alert.alert('Flagged', `The unpaid balance is now marked as disputed. It is about ${describeSafetyBooking(found)}.`);
            } else {
              Alert.alert(...changeNotice(res, 'Could not flag', 'Please try again.', 'Rumazi did not answer, so this may or may not have been saved. Open the booking to see its cash status.'));
            }
          }),
        },
      ],
    );
  }

  function handleFlagExtraGuest() {
    const shown = showNow();
    Alert.alert(
      'Flag unapproved extra guest',
      `This files a report that an unapproved guest was present. ${aboutShown(shown)}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Flag it',
          onPress: () => sendAbout(shown, 'Reporting the extra guest…', async (found) => {
            const account = currentAccountKey(), res = await reportBooking(found.booking.id, { reason: 'Unapproved extra guest', details: 'Flagged from Safety Tools.' }); if (loginEnded(account)) return;
            if (res.ok) {
              Alert.alert('Flagged', `The unapproved guest has been reported. It is about ${describeSafetyBooking(found)}.`);
            } else {
              Alert.alert(...changeNotice(res, 'Could not flag', 'Please try again.', REPORT_AGAIN));
            }
          }),
        },
      ],
    );
  }

  function handleContactSupport() {
    // Honest routing — there is no ticket system yet, so don't pretend one exists.
    Alert.alert(
      'Contact Support',
      'For booking problems, use "Report traveller" above — reports go straight to our safety team. For anything else, reach us at support@portava.app.',
      [{ text: 'OK' }],
    );
  }

  // What is known about the alerts is kept outside this screen, so leaving it and coming back forgets nothing.
  const bookingId = idOf(bookingNow()), sending = useEmergencyAlerts(bookingId).some((a) => a.state === 'sending');
  /** An alert names no booking of a later time by itself: that traveller has not met the person yet. */
  const nameable = <T extends Found | null | undefined>(b: T): T | null => (b?.kind === 'next' ? null : b);
  const notMet = (b: Found | null | undefined) => (b?.kind === 'next' ? ` ${sentence(describeSafetyBooking(b))}` : '');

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
      title: 'Which booking is it about?', about: 'Your alert has been sent. We send another one that names the booking you choose.', confirm: 'Send it', list,
      go: (which) => {
        const alert = alertStarted('Sending an alert to our safety team…');
        alertChanged(alert.id, { bookingId: which.booking.id });
        void sendAlert(alert, () => feelUnsafe(which.booking.id), { chosen: true, otherwise: `It names ${describeSafetyBooking(which)}.` });
      },
    });
  }

  async function notifySafetyTeam() {
    const alert = alertStarted(bookingNow() ? 'Sending an alert to our safety team…' : 'Checking your booking, then sending your alert…');
    let goNow!: () => void;
    const hurry = new Promise<undefined>((go) => { goNow = () => go(undefined); });
    waitingAlerts.add(goNow);
    const leaving = AppState.addEventListener('change', (state) => { if (state !== 'active') goNow(); });
    const found = await Promise.race([lookUpBooking(EMERGENCY_LOOK_UP_MS), hurry]);
    waitingAlerts.delete(goNow); leaving.remove();
    // An alert that may name an earlier booking helps more than none. Nothing else is sent about a booking read long ago.
    const named = nameable(found ?? (found === undefined && lastRead.current?.account === alert.account ? pickSafetyBooking(lastRead.current?.bookings ?? [], Date.now()) : undefined)) ?? undefined;
    alertChanged(alert.id, { bookingId: named?.booking.id, text: 'Sending an alert to our safety team…' });
    // Without a booking the server looks for the session itself, and stores the alert with it or without.
    await sendAlert(alert, () => (named ? feelUnsafe(named.booking.id, FROM_HERE, true) : feelUnsafe(null, FROM_HERE)), {
      otherwise: named ? `It names ${describeSafetyBooking(named)}.${found === undefined ? ' We could not check your bookings just now, so it may name an earlier one.' : named.certain ? '' : ` ${NOT_SURE}`}` : `It names you, but no booking, because ${found === undefined ? 'we could not check your bookings just now' : 'we found no session'}.`,
      after: (about) => (about.bookingId === null ? notMet(bookingNow()) : ''),
      another: (about) => { const list = toChoose(about, named); return list.length ? [{ text: ANOTHER, onPress: () => chooseForAlert(list) }] : []; }, // decided now that the answer is here
    });
  }

  function handleEmergency() {
    const now = bookingNow(), asked = alertCount(), name = nameable(now); // read now: what is drawn may be older
    Alert.alert(
      '🆘 Emergency',
      'If you are in immediate danger, call local emergency services now.\n\n'
        // Who is named is said before the press, when it is not surely a running session.
        + (now === undefined || (now?.kind === 'running' && now.certain) ? '' : name ? `An alert would name ${describeSafetyBooking(name)}.${name.certain ? '' : ` ${NOT_SURE}`}\n\n`
          : `We found no session here. Our server looks once more, and the answer tells you which booking the alert names, if there is one.${notMet(now)}\n\n`) + askAfterEarlier(idOf(now)),
      [
        { text: 'Cancel', style: 'cancel' },
        callForHelp,
        // Two quick presses open this twice: the second must not send again without saying so.
        { text: 'Notify safety team', style: 'destructive', onPress: () => (asked === alertCount() ? notifySafetyTeam() : handleEmergency()) },
      ],
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: color.paper }}>
      <View style={[s.header, { paddingTop: insets.top + space.md }]}><FrontStatusBar style="light" />
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard')} hitSlop={12}>
          <ArrowLeft size={20} color={color.onInk} />
        </Pressable>
        <Text style={s.headerTitle}>Safety Tools</Text>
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
              <Text style={s.noteTitle}>During active bookings</Text>
              <Text style={s.noteBody}>
                These tools are here to protect you. Use them without hesitation if you feel unsafe.
                No penalties apply when safety is the reason for ending a booking early.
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
          accessibilityLabel="Emergency button" accessibilityHint="Tap if you are in immediate danger"
        >
          <PhoneCall size={24} color={color.onInk} />
          <View>
            <Text style={emg.label}>Emergency</Text>
            <Text style={emg.sub}>Tap if you are in immediate danger</Text>
          </View>
        </Pressable>

        {/* Primary safety actions */}
        <Text style={s.sectionTitle}>Booking safety</Text>
        <View style={s.actionList}>
          <SafetyActionButton
            icon={StopCircle}
            label="End booking early"
            sub="Stop the current booking immediately. No penalty when safety-related."
            accent={color.signal}
            onPress={() => setEndOpen(showNow())} disabled={working !== null}
          />
          <SafetyActionButton
            icon={Flag}
            label="Report traveller"
            sub="Report inappropriate behaviour, policy violations, or safety concerns."
            accent={color.signal}
            onPress={() => setReportOpen(showNow())} disabled={working !== null}
          />
        </View>

        {/* Financial safety */}
        <Text style={[s.sectionTitle, { marginTop: space.xl }]}>Financial issues</Text>
        <View style={s.actionList}>
          <SafetyActionButton
            icon={DollarSign}
            label="Flag unpaid cash balance"
            sub="Traveller hasn't paid the agreed cash amount. Marks the payment as disputed."
            accent={color.warn}
            onPress={handleFlagUnpaidCash} disabled={working !== null}
          />
          <SafetyActionButton
            icon={Users}
            label="Flag unapproved extra guest"
            sub="Traveller brought an extra person not agreed to in the booking."
            accent={color.warn}
            onPress={handleFlagExtraGuest} disabled={working !== null}
          />
        </View>

        {/* Support */}
        <Text style={[s.sectionTitle, { marginTop: space.xl }]}>Get help</Text>
        <View style={s.actionList}>
          <SafetyActionButton
            icon={PhoneCall}
            label="Contact support"
            sub="How to reach our team."
            accent={color.deep}
            onPress={handleContactSupport}
          />
        </View>

        {/* Policy reminder */}
        <TravelCard style={{ padding: space.lg, marginTop: space.xl }}>
          <Text style={s.policyTitle}>Buddy safety policy</Text>
          <Text style={s.policyBody}>
            {'• You have the right to end any booking that makes you feel unsafe.\n'}
            {'• Reporting a traveller does not affect your Buddy rating.\n'}
            {'• Unapproved adult or romantic service requests must be reported immediately.\n'}
            {'• Safety reports go to our safety team.'}
          </Text>
        </TravelCard>
      </ScrollView>

      <ReasonSheet key={`report ${writer}`}
        visible={reportOpen !== null}
        title="Report traveller" about={reportOpen ? aboutShown(reportOpen) : ''}
        sub="Tell us what happened. This report is confidential and reviewed by our safety team."
        reasons={REPORT_REASONS}
        confirmLabel="Submit report" sent={reportsSent} named={reportOpen?.found} sentAbout={reportAbout} onShow={(b) => setReportOpen(showChosen(b))}
        confirmVariant="secondary"
        onClose={() => setReportOpen(null)}
        onConfirm={handleReport}
      />

      <ReasonSheet key={`end ${writer}`}
        visible={endOpen !== null}
        title="End booking early" about={endOpen ? aboutShown(endOpen) : ''}
        sub="Please tell us why you're ending this booking. No penalties apply for safety reasons."
        reasons={END_REASONS}
        confirmLabel="End booking now" sent={endsSent} named={endOpen?.found} sentAbout={endAbout} onShow={(b) => setEndOpen(showChosen(b))}
        confirmVariant="secondary"
        onClose={() => setEndOpen(null)}
        onConfirm={handleEndBooking}
      />

      {choosing && <ReasonSheet
        visible plain
        title={choosing.title} about={choosing.about}
        sub="These are your bookings of about now, and the ones to come."
        reasons={choosing.list.map(choice)}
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
  title: { ...t.heading, color: color.ink },
  about: { ...t.bodyStrong, color: color.ink, marginBottom: space.sm },
  sub: { ...t.body, color: color.mute, marginBottom: space.lg, lineHeight: 22 },
  aside: { minHeight: 44, justifyContent: 'center', marginBottom: space.md },
  asideText: { ...t.bodyStrong, color: color.signal },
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
