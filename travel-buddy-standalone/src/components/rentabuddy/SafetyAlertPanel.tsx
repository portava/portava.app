/**
 * The alert to the safety team, in the same words for the traveller and the Buddy: how one is sent and what is said about
 * it, the strip that stays until it is known what became of it, and a panel with both for the screens that have nothing
 * else to offer (a session that is loading, refused or not loaded, and Rent a Buddy switched off).
 *
 * Nothing here promises that somebody reads an alert at once.
 */
import React from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { AlertTriangle, PhoneCall } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { feelUnsafe, type AlertAbout, type AlertBooking } from '../../services/rentABuddy.ts';
import { describeSafetyBooking, type NamedBooking } from '../../services/rentABuddySafetyBooking.ts';
import { mayHaveArrived, noReply } from '../../services/rentABuddyBookingErrors.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';
import {
  alertChanged, alertCount, alertStarted, alertTime, alertToShow, dismissAlert, knownAlerts, maybeEarlierBooking, useEmergencyAlerts, whoIsThere, type EmergencyAlert,
} from './emergencyAlerts.ts';

export const DANGER = 'If you are in danger, call local emergency services now.';
export const NO_PROMISE = 'We cannot say when they will read it.';
export const NOT_SURE = 'We are not sure that this is the right one.', ANOTHER = 'It is about another one';
const EARLIER = 'It may have been about an earlier booking.', TWICE = 'Another one can reach our safety team twice, which does no harm. Do you want to send it?';
type Button = { text: string; style?: 'cancel' | 'destructive'; onPress?: () => void };

/** Alerts that wait for the booking. When the app is about to leave the front its timers may stop, so they are sent at once. */
export const waitingAlerts = new Set<() => void>();
export const callForHelp = { text: 'Call emergency services', style: 'destructive' as const, onPress: () => { for (const go of [...waitingAlerts]) go(); void Linking.openURL('tel:112'); } };

/** What is known of the alerts before, and the question whether to send one now. */
export function askAfterEarlier(bookingId: string | null | undefined): string {
  const known = knownAlerts(bookingId), open = known.filter((a) => a.state !== 'sent').pop(), sent = known.filter((a) => a.state === 'sent').pop();
  const earlier = (a: EmergencyAlert) => maybeEarlierBooking(a, bookingId);
  if (!open) {
    return !sent ? 'Do you also want to notify our safety team?'
      : earlier(sent) ? `You sent an alert at ${alertTime(sent.at)}. ${EARLIER} Do you want to send one now?`
      : `Our safety team already has your alert of ${alertTime(sent.at)}. Do you want to send another one?`;
  }
  return (sent && !earlier(sent) ? `Our safety team already has your alert of ${alertTime(sent.at)}. ` : '') + {
    sending: `Your alert of ${alertTime(open.at)} is on its way, and Rumazi has not answered yet. ${TWICE}`,
    unknown: `Your last alert may have arrived. You sent it at ${alertTime(open.at)}, and Rumazi did not confirm it. ${earlier(open) ? `${EARLIER} ` : ''}${TWICE}`,
    failed: `Your alert of ${alertTime(open.at)} did not reach our safety team. Do you also want to notify our safety team?`,
    sent: '',
  }[open.state];
}

/** A booking of the server's answer, for the words that describe one. */
export const fromAnswer = (b: AlertBooking): NamedBooking =>
  ({ kind: b.kind, booking: { id: b.bookingId, status: b.status, bookingDate: b.date, startTime: b.startTime, completedAt: b.endedAt, travelerName: b.person } });
/** Which booking the server put into an alert: exactly what it answered. `chosen`: the person had chosen one. */
export function aboutText(about: AlertAbout, chosen = false): string {
  const others = about.others.map((b) => describeSafetyBooking(fromAnswer(b))), more = others.length - 3;
  // A person chose the booking. The other meetings of that moment are said beside it.
  if (about.certain && about.bookingId !== null) return `It names ${describeSafetyBooking(fromAnswer(about))}.${others.length ? ` There is also ${others.slice(0, 3).join('; and ')}${more > 0 ? `; and ${more} more` : ''}.` : ''}`;
  const maybe = others.length ? ` It may ${about.bookingId ? 'also ' : ''}be about ${others.slice(0, 3).join('; or ')}${more > 0 ? `; or ${more} more` : ''}.` : '';
  if (about.bookingId !== null) return `It names ${describeSafetyBooking(fromAnswer(about))}. ${NOT_SURE}${maybe}`;
  if (about.unread) return chosen ? 'It names you, but not yet the booking you chose, because we could not check it just now. We look at it again.' : 'It names you, but no booking, because we could not check your bookings just now. We look at them again.';
  return `It names you, but no booking, because we found no session.${maybe}`;
}
/** What is said of an alert that arrived. `otherwise`: for an older server, whose answer says nothing about the booking. `another`: more to press, from the answer. */
export interface Sent { chosen?: boolean; otherwise: string; after?: (about: AlertAbout) => string; another?: (about: AlertAbout | undefined) => Button[] }
/** The answer's own list is enough to offer another booking. */
const anotherOf = (about: AlertAbout | undefined): Button[] => (about?.others.length ? [{ text: ANOTHER, onPress: () => askOther(about.others.map(fromAnswer)) }] : []);
/** In dialogs only, so it works on every screen and also when the one that sent the alert is gone. */
export function askOther([b, ...rest]: NamedBooking[]): void {
  Alert.alert('Which booking is it about?', `Your alert has been sent. We can send another one that names ${describeSafetyBooking(b!)}.`, [
    { text: 'Cancel', style: 'cancel' },
    ...(rest.length ? [{ text: 'Another one', onPress: () => askOther(rest) }] : []),
    { text: 'Send it', onPress: () => { void alertAbout(b!.booking.id); } },
  ]);
}

/** What a later dialog says once more, because on Android it closes the one with the news of the alert; and what could be pressed there. */
export interface Told { said: string; another: Button[] }

/** Sends an alert that was started, and says what became of it: on screen at once, and in the strip for as long as it is open. Null: nothing was said of it to this person. */
export async function sendAlert(alert: EmergencyAlert, send: () => ReturnType<typeof feelUnsafe>, { chosen, otherwise, after, another = anotherOf }: Sent): Promise<Told | null> {
  const ended = (state: EmergencyAlert['state'], title: string, said: string, then = DANGER, extra: Button[] = []): Told => {
    alertChanged(alert.id, { state, text: `${said} ${then}` });
    Alert.alert(title, `${said} ${then}`, [{ text: 'OK' }, ...extra, callForHelp]);
    return { said, another: extra };
  };
  if (currentAccountKey() !== alert.account) {
    ended('failed', 'Could not notify', `Nothing was sent, because ${whoIsThere(alert.account) === 'nobody' ? 'you are signed out' : 'the account on this phone changed'}.`);
    return null;
  }
  const res = await send().catch(() => ({ ok: false as const, error: 'no_answer' }));
  // The record went with the account. The next account is told nothing. A person whose own login ended must not wait for help.
  if (loginEnded(alert.account)) return null;
  if (res.ok) {
    const about = res.data?.about;
    if (about) alertChanged(alert.id, { bookingId: about.bookingId ?? undefined });
    const arrived = 'Our safety team has your alert.', told = ended('sent', 'Safety team notified', `${arrived} ${about ? `${aboutText(about, chosen)}${after?.(about) ?? ''}` : otherwise}`, `${NO_PROMISE} ${DANGER}`, another(about));
    return about?.others.length ? told : { said: arrived, another: [] };
  }
  if (noReply(res)) return ended('unknown', 'No reply yet', 'Rumazi did not answer, so our safety team may not know.');
  // The server can fail after it stored the alert.
  if (mayHaveArrived(res)) return ended('unknown', 'Your alert may not have arrived', 'Something went wrong at Rumazi, so your alert may or may not have arrived.');
  return ended('failed', 'Could not notify', 'Our safety team did not get your alert.');
}

/**
 * True when the login that sent an alert has ended before its answer came. Another account is told nothing about it. With
 * nobody signed in, the person who pressed is probably still there and must not wait for help.
 */
export function loginEnded(account: string | undefined): boolean {
  const there = whoIsThere(account);
  if (there === 'nobody') Alert.alert('You are signed out', DANGER, [{ text: 'OK' }, callForHelp]);
  return there !== 'same';
}

/** What a screen can offer from the server's answer. A dialog on Android has room for three buttons, so `text` says it where another booking is offered. */
export type Offer = (about: AlertAbout) => { button: Button; text: string } | null;
/** Sends an alert for a booking the person has opened, or for none. */
export function alertAbout(bookingId: string | null, offer?: Offer): Promise<Told | null> {
  const alert = alertStarted('Sending an alert to our safety team…');
  alertChanged(alert.id, { bookingId: bookingId ?? undefined });
  return sendAlert(alert, () => feelUnsafe(bookingId), {
    chosen: bookingId !== null, otherwise: bookingId ? 'It names this booking.' : 'It names you, but no booking.',
    after: (about) => { const more = about.others.length ? offer?.(about) : null; return more ? ` ${more.text}` : ''; },
    another: (about) => { const more = about && !about.others.length ? offer?.(about) : null; return more ? [more.button] : anotherOf(about); },
  });
}
/** Sends one about a booking without a dialog, for a screen that has its own. The strip keeps it as any other. Answers what it names, and what can be pressed, or null when it did not surely arrive. */
export async function alertInstead(bookingId: string, details: string): Promise<{ names: string; another: Button[] } | null> {
  const alert = alertStarted('Sending an alert to our safety team…'), res = await feelUnsafe(bookingId, details).catch(() => ({ ok: false as const, error: 'no_answer' }));
  alertChanged(alert.id, res.ok ? { state: 'sent', bookingId: res.data?.about ? res.data.about.bookingId ?? undefined : bookingId } : mayHaveArrived(res) ? { state: 'unknown', text: `Rumazi did not confirm it, so our safety team may not know. ${DANGER}` } : { state: 'failed', text: `Our safety team did not get it. ${DANGER}` });
  return !res.ok ? null : { names: res.data?.about ? aboutText(res.data.about, true) : '', another: anotherOf(res.data?.about) };
}
/** Asks first. `also`: what else the person is told will happen, and `after` does it, once the alert was answered or its time is over. What it shows then says again what became of the alert. */
export function askAndAlert(bookingId: string | null, also = '', after?: (told: Told | null) => void, offer?: Offer): void {
  const asked = alertCount(), account = currentAccountKey(), done = (told: Told | null) => { if (whoIsThere(account) === 'same') after?.(told); };
  Alert.alert('Are you feeling unsafe?', `We can send an alert to our safety team${also}. ${NO_PROMISE} ${DANGER}\n\n${askAfterEarlier(bookingId)}`, [
    { text: 'Cancel', style: 'cancel' },
    callForHelp,
    // Two quick presses open this twice: the second must not send again without saying so.
    { text: 'Notify safety team', style: 'destructive', onPress: () => { if (asked === alertCount()) void alertAbout(bookingId, offer).then(done); else askAndAlert(bookingId, also, after, offer); } },
  ]);
}

/** What became of the alerts, with the emergency call. One that did not surely arrive stays until the person dismisses it. */
export function EmergencyStrip({ bookingId, always = false }: { bookingId: string | null | undefined; always?: boolean }) {
  const known = useEmergencyAlerts(bookingId), opened = React.useRef(alertCount()).current, shown = alertToShow(known);
  const text = !shown || (shown.state === 'sent' && shown.id > opened) ? null
    : shown.state === 'sending' || (shown.state !== 'sent' && shown.id > opened) ? shown.text
    : shown.state !== 'sent' ? `Your alert of ${alertTime(shown.at)}: ${shown.text}${maybeEarlierBooking(shown, bookingId) ? ` ${EARLIER}` : ''}`
    : maybeEarlierBooking(shown, bookingId) ? `You sent an alert at ${alertTime(shown.at)}, and our safety team got it. ${EARLIER}` : `Our safety team got your alert of ${alertTime(shown.at)}.`;
  if (!text && !always) return null;
  return (
    <View style={strip.wrap} testID="emergency-strip">
      {text ? (
        <View style={strip.row}>
          {shown!.state === 'sending' && <ActivityIndicator color={brand.accent} />}
          <Text style={strip.text} accessibilityRole="alert" accessibilityLiveRegion="assertive">{text}</Text>
          {shown!.state === 'unknown' || shown!.state === 'failed' ? (
            <Pressable style={({ pressed }) => [strip.dismissBtn, pressed && strip.pressed]} onPress={() => dismissAlert(shown!.id)} accessibilityRole="button" accessibilityLabel="Dismiss this message" testID="emergency-dismiss">
              <Text style={strip.dismiss}>Dismiss</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <Pressable style={({ pressed }) => [strip.call, pressed && strip.pressed]} onPress={callForHelp.onPress} accessibilityRole="button" testID="emergency-call">
        <PhoneCall size={21} strokeWidth={2.4} color={brand.paper} />
        <Text style={strip.callText}>Call emergency services</Text>
      </Pressable>
    </View>
  );
}

/** For a screen that has nothing else to offer. */
export function SafetyAlertPanel({ bookingId = null }: { bookingId?: string | null }) {
  return (
    <View style={strip.panel} testID="safety-alert-panel">
      <Pressable style={({ pressed }) => [strip.unsafe, pressed && strip.pressed]} onPress={() => askAndAlert(bookingId)} accessibilityRole="button" testID="safety-alert-button">
        <AlertTriangle size={24} strokeWidth={2.3} color={brand.ink} />
        <Text style={strip.unsafeText}>I feel unsafe</Text>
      </Pressable>
      <EmergencyStrip bookingId={bookingId ?? undefined} always />
    </View>
  );
}

const strip = StyleSheet.create({
  wrap: { padding: 16, gap: 10 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, borderRadius: corner.tile, paddingLeft: 18, paddingRight: 10, paddingVertical: 12, backgroundColor: brand.ink },
  text: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.3, color: brand.paper, flexGrow: 1, flexShrink: 1, flexBasis: 170 },
  dismissBtn: { minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 17, backgroundColor: brand.paper },
  dismiss: { ...voice.button, fontSize: 15, color: brand.ink },
  // The red of an emergency, and nothing else on these pages has it.
  call: { minHeight: 58, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 11, borderRadius: 29, paddingHorizontal: 22, paddingVertical: 14, backgroundColor: '#C0392B' },
  callText: { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.paper, flexShrink: 1 },
  panel: { alignSelf: 'stretch' },
  unsafe: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 62, marginHorizontal: 16, marginTop: 16, marginBottom: -6, borderRadius: corner.tile, paddingHorizontal: 20, paddingVertical: 16, backgroundColor: brand.tint },
  unsafeText: { ...voice.card, color: brand.ink, flexShrink: 1 },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});
