/**
 * The alert to the safety team, in the same words for the traveller and the Buddy: how one is sent and what is said about
 * it, the strip that stays until it is known what became of it, and a panel with both for the screens that have nothing
 * else to offer (a session that is loading, refused or not loaded, and Rent a Buddy switched off).
 *
 * Nothing here promises that somebody reads an alert at once.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { AlertTriangle, PhoneCall } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts';
import { feelUnsafe, type AlertAbout, type AlertBooking } from '../../services/rentABuddy.ts';
import { describeSafetyBooking, type NamedBooking } from '../../services/rentABuddySafetyBooking.ts';
import { mayHaveArrived, noReply } from '../../services/rentABuddyBookingErrors.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';
import {
  alertChanged, alertCount, alertStarted, alertTime, alertToShow, dismissAlert, knownAlerts, maybeEarlierBooking, useEmergencyAlerts, whoIsThere, type EmergencyAlert,
} from './emergencyAlerts.ts'; import { Alert, callEmergencyServices } from './emergencyCall.ts'; import { tr, sentenceGap, joinSentences } from '../../i18n/index.ts';

export const DANGER = tr('buddyHost.ifDangerCallLocalEmergencyServicesNow');
export const NO_PROMISE = tr('buddyHost.weCannotSayWhenTheyWillRead');
export const NOT_SURE = tr('buddyHost.weNotSureRightOne'), ANOTHER = tr('buddyHost.itAboutAnotherOne');
const EARLIER = tr('buddyHost.itMayHaveBeenAboutEarlierBooking'), TWICE = tr('buddyHost.anotherOneCanReachOurSafetyTeam');
type Button = { text: string; style?: 'cancel' | 'destructive'; onPress?: () => void };

/** Alerts that wait for the booking. When the app is about to leave the front its timers may stop, so they are sent at once. */
export const waitingAlerts = new Set<() => void>();
export const callForHelp = { text: tr('buddyHost.callEmergencyServices'), style: 'destructive' as const, onPress: () => { for (const go of [...waitingAlerts]) go(); callEmergencyServices(); } };

/** What is known of the alerts before, and the question whether to send one now. */
export function askAfterEarlier(bookingId: string | null | undefined): string {
  const known = knownAlerts(bookingId), open = known.filter((a) => a.state !== 'sent').pop(), sent = known.filter((a) => a.state === 'sent').pop();
  const earlier = (a: EmergencyAlert) => maybeEarlierBooking(a, bookingId);
  if (!open) {
    return !sent ? tr('buddyHost.doAlsoWantNotifyOurSafetyTeam')
      : earlier(sent) ? tr('buddyHost.youSentAlertDoWantSendOne', { alertTime: alertTime(sent.at), earlier: EARLIER })
      : tr('buddyHost.ourSafetyTeamAlreadyHasAlertDo', { alertTime: alertTime(sent.at) });
  }
  return (sent && !earlier(sent) ? `${tr('buddyHost.ourSafetyTeamAlreadyHasAlertOf', { alertTime: alertTime(sent.at) })}${sentenceGap()}` : '') + {
    sending: tr('buddyHost.yourAlertWayPortavaHasNotAnswered', { alertTime: alertTime(open.at), twice: TWICE }),
    unknown: tr('buddyHost.yourLastAlertMayHaveArrivedSent', { alertTime: alertTime(open.at), value: earlier(open) ? `${EARLIER}${sentenceGap()}` : '', twice: TWICE }),
    failed: tr('buddyHost.yourAlertDidNotReachOurSafety', { alertTime: alertTime(open.at) }),
    sent: '',
  }[open.state];
}

/** A booking of the server's answer, for the words that describe one. */
export const fromAnswer = (b: AlertBooking): NamedBooking =>
  ({ kind: b.kind, booking: { id: b.bookingId, status: b.status, bookingDate: b.date, startTime: b.startTime, completedAt: b.endedAt, travelerName: b.person } });
/** Which booking the server put into an alert: exactly what it answered. `chosen`: the person had chosen one. */
export function aboutText(about: AlertAbout, chosen = false): string {
  const others = about.others.map((b) => describeSafetyBooking(fromAnswer(b))), more = others.length - 3, listed = (key: 'buddyHost.bookingAndBooking' | 'buddyHost.bookingOrBooking') => others.slice(0, 3).reduceRight((rest, first) => tr(key, { first, rest }));
  // A person chose the booking. The other meetings of that moment are said beside it.
  if (about.certain && about.bookingId !== null) return tr('buddyHost.itNames', { safetyBooking: describeSafetyBooking(fromAnswer(about)), value: others.length ? (more > 0 ? `${sentenceGap()}${tr('buddyHost.thereAlsoMore', { others: listed('buddyHost.bookingAndBooking'), count: more })}` : `${sentenceGap()}${tr('buddyHost.thereIsAlso', { others: listed('buddyHost.bookingAndBooking') })}`) : '' });
  const maybe = others.length ? (about.bookingId ? more > 0 ? `${sentenceGap()}${tr('buddyHost.itMayAlsoAboutMore', { others: listed('buddyHost.bookingOrBooking'), count: more })}` : `${sentenceGap()}${tr('buddyHost.itMayAlsoAbout', { others: listed('buddyHost.bookingOrBooking') })}` : more > 0 ? `${sentenceGap()}${tr('buddyHost.itMayAboutMore', { others: listed('buddyHost.bookingOrBooking'), count: more })}` : `${sentenceGap()}${tr('buddyHost.itMayBeAbout', { others: listed('buddyHost.bookingOrBooking') })}`) : '';
  if (about.bookingId !== null) return tr('buddyHost.itNames2', { safetyBooking: describeSafetyBooking(fromAnswer(about)), notSure: NOT_SURE, maybe });
  if (about.unread) return chosen ? tr('buddyHost.itNamesButNotYetBookingChose') : tr('buddyHost.itNamesButNoBookingBecauseWe');
  return tr('buddyHost.itNamesButNoBookingBecauseWe2', { maybe });
}
/** What is said of an alert that arrived. `otherwise`: for an older server, whose answer says nothing about the booking. `another`: more to press, from the answer. */
export interface Sent { chosen?: boolean; otherwise: string; after?: (about: AlertAbout) => string; another?: (about: AlertAbout | undefined) => Button[] }
/** The answer's own list is enough to offer another booking. */
const anotherOf = (about: AlertAbout | undefined): Button[] => (about?.others.length ? [{ text: ANOTHER, onPress: () => askOther(about.others.map(fromAnswer)) }] : []);
/** In dialogs only, so it works on every screen and also when the one that sent the alert is gone. */
export function askOther([b, ...rest]: NamedBooking[]): void {
  Alert.alert(tr('buddyHost.whichBookingAbout'), tr('buddyHost.yourAlertHasBeenSentWeCan', { safetyBooking: describeSafetyBooking(b!) }), [
    { text: tr('common.cancel'), style: 'cancel' },
    ...(rest.length ? [{ text: tr('buddyHost.anotherOne'), onPress: () => askOther(rest) }] : []),
    { text: tr('buddyHost.sendIt'), onPress: () => { void alertAbout(b!.booking.id); } },
  ]);
}

/** What a later dialog says once more, because on Android it closes the one with the news of the alert; and what could be pressed there. */
export interface Told { said: string; another: Button[] }

/** Sends an alert that was started, and says what became of it: on screen at once, and in the strip for as long as it is open. Null: nothing was said of it to this person. */
export async function sendAlert(alert: EmergencyAlert, send: () => ReturnType<typeof feelUnsafe>, { chosen, otherwise, after, another = anotherOf }: Sent): Promise<Told | null> {
  const ended = (state: EmergencyAlert['state'], title: string, said: string, then = DANGER, extra: Button[] = []): Told => {
    alertChanged(alert.id, { state, text: joinSentences(said, then) });
    Alert.alert(title, joinSentences(said, then), [{ text: tr('common.ok') }, ...extra, callForHelp]);
    return { said, another: extra };
  };
  if (currentAccountKey() !== alert.account) {
    ended('failed', tr('buddyHost.couldNotNotify'), whoIsThere(alert.account) === 'nobody' ? tr('buddyHost.nothingSentBecauseSignedOut') : tr('buddyHost.nothingSentBecauseAccountPhoneChanged'));
    return null;
  }
  const res = await send().catch(() => ({ ok: false as const, error: 'no_answer' }));
  // The record went with the account. The next account is told nothing. A person whose own login ended must not wait for help.
  if (loginEnded(alert.account)) return null;
  if (res.ok) {
    const about = res.data?.about;
    if (about) alertChanged(alert.id, { bookingId: about.bookingId ?? undefined });
    const arrived = tr('buddyHost.ourSafetyTeamHasAlert'), told = ended('sent', tr('buddyHost.safetyTeamNotified'), joinSentences(arrived, about ? `${aboutText(about, chosen)}${after?.(about) ?? ''}` : otherwise), joinSentences(NO_PROMISE, DANGER), another(about));
    return about?.others.length ? told : { said: arrived, another: [] };
  }
  if (noReply(res)) return ended('unknown', tr('buddyHost.noReplyYet'), tr('buddyHost.portavaDidNotAnswerSoOurSafety'));
  // The server can fail after it stored the alert.
  if (mayHaveArrived(res)) return ended('unknown', tr('buddyHost.yourAlertMayNotHaveArrived'), tr('buddyHost.somethingWentWrongPortavaSoAlertMay'));
  return ended('failed', tr('buddyHost.couldNotNotify'), tr('buddyHost.ourSafetyTeamDidNotGetAlert'));
}

/**
 * True when the login that sent an alert has ended before its answer came. Another account is told nothing about it. With
 * nobody signed in, the person who pressed is probably still there and must not wait for help.
 */
export function loginEnded(account: string | undefined): boolean {
  const there = whoIsThere(account);
  if (there === 'nobody') Alert.alert(tr('buddyHost.youAreSignedOut'), DANGER, [{ text: tr('common.ok') }, callForHelp]);
  return there !== 'same';
}

/** What a screen can offer from the server's answer. A dialog on Android has room for three buttons, so `text` says it where another booking is offered. */
export type Offer = (about: AlertAbout) => { button: Button; text: string } | null;
/** Sends an alert for a booking the person has opened, or for none. */
export function alertAbout(bookingId: string | null, offer?: Offer): Promise<Told | null> {
  const alert = alertStarted(tr('buddyHost.sendingAlertOurSafetyTeam'));
  alertChanged(alert.id, { bookingId: bookingId ?? undefined });
  return sendAlert(alert, () => feelUnsafe(bookingId), {
    chosen: bookingId !== null, otherwise: bookingId ? tr('buddyHost.itNamesThisBooking') : tr('buddyHost.itNamesButNoBooking'),
    after: (about) => { const more = about.others.length ? offer?.(about) : null; return more ? `${sentenceGap()}${more.text}` : ''; },
    another: (about) => { const more = about && !about.others.length ? offer?.(about) : null; return more ? [more.button] : anotherOf(about); },
  });
}
/** Sends one about a booking without a dialog, for a screen that has its own. The strip keeps it as any other. Answers what it names, and what can be pressed, or null when it did not surely arrive. */
export async function alertInstead(bookingId: string, details: string): Promise<{ names: string; another: Button[] } | null> {
  const alert = alertStarted(tr('buddyHost.sendingAlertOurSafetyTeam')), res = await feelUnsafe(bookingId, details).catch(() => ({ ok: false as const, error: 'no_answer' }));
  alertChanged(alert.id, res.ok ? { state: 'sent', bookingId: res.data?.about ? res.data.about.bookingId ?? undefined : bookingId } : mayHaveArrived(res) ? { state: 'unknown', text: tr('buddyHost.portavaDidNotConfirmSoOurSafety', { danger: DANGER }) } : { state: 'failed', text: tr('buddyHost.ourSafetyTeamDidNotGet', { danger: DANGER }) });
  return !res.ok ? null : { names: res.data?.about ? aboutText(res.data.about, true) : '', another: anotherOf(res.data?.about) };
}
/** Asks first. `also`: what it is about and what else will happen, as the end of the sentence that offers the alert, and `after` does it, once the alert was answered or its time is over. What it shows then says again what became of the alert. */
export function askAndAlert(bookingId: string | null, also = '', after?: (told: Told | null) => void, offer?: Offer): void {
  const asked = alertCount(), account = currentAccountKey(), done = (told: Told | null) => { if (whoIsThere(account) === 'same') after?.(told); };
  Alert.ask(tr('buddyHost.areYouFeelingUnsafe'), tr('buddyHost.weCanSendAlertOurSafetyTeam', { also: also && `${sentenceGap()}${also}`, noPromise: NO_PROMISE, danger: DANGER, askAfterEarlier: askAfterEarlier(bookingId) }), [
    { text: tr('common.cancel'), style: 'cancel' },
    callForHelp,
    // Two quick presses open this twice: the second must not send again without saying so.
    { text: tr('buddyHost.notifySafetyTeam'), style: 'destructive', onPress: () => { if (asked === alertCount()) void alertAbout(bookingId, offer).then(done); else askAndAlert(bookingId, also, after, offer); } },
  ]);
}

/** What became of the alerts, with the emergency call. One that did not surely arrive stays until the person dismisses it. */
export function EmergencyStrip({ bookingId, always = false }: { bookingId: string | null | undefined; always?: boolean }) {
  const known = useEmergencyAlerts(bookingId), opened = React.useRef(alertCount()).current, shown = alertToShow(known);
  const text = !shown || (shown.state === 'sent' && shown.id > opened) ? null
    : shown.state === 'sending' || (shown.state !== 'sent' && shown.id > opened) ? shown.text
    : shown.state !== 'sent' ? tr('buddyHost.yourAlertOf', { alertTime: alertTime(shown.at), text: shown.text, value: maybeEarlierBooking(shown, bookingId) ? `${sentenceGap()}${EARLIER}` : '' })
    : maybeEarlierBooking(shown, bookingId) ? tr('buddyHost.youSentAlertOurSafetyTeamGot', { alertTime: alertTime(shown.at), earlier: EARLIER }) : tr('buddyHost.ourSafetyTeamGotAlert', { alertTime: alertTime(shown.at) });
  if (!text && !always) return null;
  return (
    <View style={strip.wrap} testID="emergency-strip">
      {text ? (
        <View style={strip.row}>
          {shown!.state === 'sending' && <ActivityIndicator color={color.signal} />}
          <Text style={strip.text} accessibilityRole="alert" accessibilityLiveRegion="assertive">{text}</Text>
          {shown!.state === 'unknown' || shown!.state === 'failed' ? (
            <Pressable onPress={() => dismissAlert(shown!.id)} hitSlop={12} accessibilityRole="button" accessibilityLabel={tr('buddyHost.dismissThisMessage')} testID="emergency-dismiss">
              <Text style={strip.dismiss}>{tr('common.close')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <Pressable style={strip.call} onPress={callForHelp.onPress} accessibilityRole="button" testID="emergency-call">
        <PhoneCall size={18} color={color.onInk} />
        <Text style={strip.callText}>{tr('buddyHost.callEmergencyServices')}</Text>
      </Pressable>
    </View>
  );
}

/** For a screen that has nothing else to offer. */
export function SafetyAlertPanel({ bookingId = null }: { bookingId?: string | null }) {
  return (
    <View style={strip.panel} testID="safety-alert-panel">
      <Pressable style={strip.unsafe} onPress={() => askAndAlert(bookingId)} accessibilityRole="button" testID="safety-alert-button">
        <AlertTriangle size={16} color={color.signal} />
        <Text style={strip.unsafeText}>{tr('buddyHost.iFeelUnsafe')}</Text>
      </Pressable>
      <EmergencyStrip bookingId={bookingId ?? undefined} always />
    </View>
  );
}

const strip = StyleSheet.create({
  wrap: { padding: space.lg, gap: space.md, backgroundColor: color.paperRaised, borderBottomWidth: 1, borderBottomColor: color.haze },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  text: { ...t.bodyStrong, color: color.ink, flex: 1 },
  dismiss: { ...t.bodyStrong, color: color.deep },
  call: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, backgroundColor: '#C0392B', borderRadius: radius.md, padding: space.md },
  callText: { ...t.bodyStrong, color: color.onInk, flexShrink: 1 },
  panel: { alignSelf: 'stretch', backgroundColor: color.paperRaised, borderTopWidth: 1, borderTopColor: color.haze },
  unsafe: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.lg, minHeight: 48 },
  unsafeText: { ...t.bodyStrong, color: color.signal, flexShrink: 1 },
});
