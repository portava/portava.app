/**
 * The emergency calls of a Rent a Buddy session. Every button dialled 112, which is neither the police of Vietnam (113)
 * nor an ambulance in Thailand (1669). The numbers come from the country essentials, as in EmergencyHelpSheet, for the
 * country that the booking of the session names. They are read together with the booking, so a press waits for nothing:
 *
 *   one number for everything   it is dialled at once;
 *   more than one               the person chooses, and reads which country the numbers are of;
 *   nothing known (yet)         112, which a mobile phone takes for an emergency call in most countries.
 */
import { useCallback } from 'react';
import { Alert as PhoneAlert, AppState, Linking, Platform, type AlertButton } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { readCountryEssentials, type CountryEssentials } from '../../services/countryEssentials.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';
import { READ_ANSWER_MS, answerWithin } from '../../lib/answerWithin.ts';
import type { AccountAlertOptions } from '../../lib/webAlert.ts';
import { countryName } from '../../i18n/countries.ts';
import { inBrackets, joinSentences, tr } from '../../i18n/index.ts';
import { inARow } from '../../lib/inARow.ts';
import { dialNumbersFor, type DialNumber } from '../safeReturn/EmergencyHelpSheet.tsx';
import { whoIsThere } from './emergencyAlerts.ts';

const ANYWHERE = '112';
/** For so long after its page was in front last, a person is taken to be where the session is. The next one may be in another country. */
const LASTS_MS = 24 * 3_600_000;

let here: { country: string; met: boolean; account: string | undefined; at: number } | null = null;
const current = () => (here && Date.now() - here.at < LASTS_MS && whoIsThere(here.account) !== 'another' ? here : null);

/** What the server answered. `numbers` empty: it has none. `note`: what must stand beside them, that they can change. */
const known = new Map<string, { numbers: DialNumber[]; note: string }>();
const local = () => known.get(current()?.country ?? '');

/** What a person can choose from. The number for everything stands for the police too, so there are never more than three. */
function numbersIn(essentials: CountryEssentials): DialNumber[] {
  const { all, ambulance, fire } = essentials.emergency ?? {}, only = (emergency: CountryEssentials['emergency']) => dialNumbersFor({ ...essentials, emergency });
  return only({ all }).length ? only({ all, ambulance, fire }) : dialNumbersFor(essentials);
}

/**
 * A network that is weak for a moment must not leave a whole session with 112. A read without an answer is repeated soon,
 * and then with every minute of a page of the session, with the app coming to the front and with every press.
 */
const AGAIN_MS = [5_000, 20_000], EVERY_MS = 60_000;
const reading = new Set<string>();
let soon: ReturnType<typeof setTimeout> | undefined;
function readNumbers(country: string, time = 0): void {
  if (known.has(country) || reading.has(country)) return;
  clearTimeout(soon); reading.add(country);
  const read = readCountryEssentials(country).then((answer) => {
    const numbers = answer?.essentials ? numbersIn(answer.essentials) : [];
    if (answer) known.set(country, { numbers, note: numbers.length ? answer.essentials!.disclaimer : '' });
  }).catch(() => {});
  // Nobody waits longer for one read, but its answer counts whenever it comes.
  void answerWithin(READ_ANSWER_MS, () => read, undefined).then(() => {
    reading.delete(country);
    if (!known.has(country) && time < AGAIN_MS.length) soon = setTimeout(() => readNumbers(country, time + 1), AGAIN_MS[time]);
  });
}

/**
 * A screen that is in front says in which country its session is (null: an older server, or a booking without one).
 * `met` false: it is not a meeting of now, so it says nothing against a session that is known.
 */
export function sessionIn(country: string | null | undefined, met = true): void {
  const before = current();
  if (!met && (before?.met || !country)) return;
  // After a login has ended the session is still that person's, and not of the next one who signs in.
  const account = before?.country === country && whoIsThere(before?.account) === 'nobody' ? before?.account : currentAccountKey();
  here = country ? { country, met, account, at: Date.now() } : null;
  if (country) readNumbers(country);
}

/** For the page of one session, once its booking was read: when the page or the app comes to the front, because a page above it may have been about a booking in another country, and every minute. */
export function useSessionIn(booking: { country?: string | null } | null): void {
  useFocusEffect(useCallback(() => {
    if (!booking) return undefined;
    const say = () => sessionIn(booking.country);
    say();
    const front = AppState.addEventListener('change', (state) => { if (state === 'active') say(); });
    const minutes = setInterval(say, EVERY_MS);
    return () => { front.remove(); clearInterval(minutes); };
  }, [booking]));
}

/** Set while notices wait, and ends it. They wait no longer than this for somebody who is in the app, so that none is lost. */
let endHold: (() => void) | null = null;
const MOST_MS = 60_000, LEAVES_MS = 1_000; // the phone's own app is in front by then
let waiting: Array<{ account: string | undefined; notice: Parameters<typeof PhoneAlert.alert> }> = [];

/**
 * Alert.alert for the screens of a session. What comes in while somebody is choosing or calling a number waits: on Android
 * a second dialog closes the first one, on an iPhone it covers it, and the numbers would be gone.
 */
export const Alert = {
  alert: (...notice: Parameters<typeof PhoneAlert.alert>): void => {
    if (endHold) waiting.push({ account: currentAccountKey(), notice }); else PhoneAlert.alert(...notice);
  },
  /** For the emergency buttons of the screen. Who can press one sees no numbers any more, whatever became of them: this never waits. */
  ask: (...question: Parameters<typeof PhoneAlert.alert>): void => { endHold?.(); PhoneAlert.alert(...question); },
};

/** Android loses a dialog that is opened while another app is in front, so nothing is shown before the person is back. */
function onceInFront(go: () => void): void {
  if (!['background', 'inactive'].includes(AppState.currentState)) { go(); return; }
  const back = AppState.addEventListener('change', (state) => { if (state === 'active') { back.remove(); go(); } });
}
/** From now on notices wait, until the function in the answer is called. A later hold takes over from this one. */
function hold(): () => void {
  const end = () => {
    if (endHold !== end) return;
    endHold = null; clearTimeout(most);
    const waited = waiting; waiting = [];
    for (const { account, notice } of waited) if (whoIsThere(account) !== 'another') PhoneAlert.alert(...notice);
  };
  const most = setTimeout(() => onceInFront(end), MOST_MS);
  endHold = end;
  return end;
}

function askAbout(title: string, text: string, buttons: AlertButton[]): void {
  const end = hold(), options: AccountAlertOptions = { cancelable: true, onDismiss: end, first: true };
  PhoneAlert.alert(title, text, buttons.map((button) => ({ ...button, onPress: button.onPress ?? end })), options);
}

function dial(number: string): void {
  const end = hold();
  setTimeout(() => onceInFront(end), LEAVES_MS);
  // A device that cannot call shows the number, for another phone.
  Linking.openURL(`tel:${number}`).catch(() => { askAbout(tr('buddyHost.emergencyServices'), number, [{ text: tr('common.ok') }]); });
}
const cancel = (): AlertButton => ({ text: tr('common.cancel'), style: 'cancel' });

/** "Call emergency services", wherever it stands in Rent a Buddy. */
export function callEmergencyServices(): void {
  const place = current(), { numbers, note } = local() ?? { numbers: [], note: '' };
  if (place && !numbers.length) readNumbers(place.country); // for the next press; this one does not wait
  if (!place || numbers.length < 2) { dial(numbers[0]?.number ?? ANYWHERE); return; }
  const calls = numbers.map(({ number, reaches }): AlertButton => ({ text: tr('safety.call', { number, reaches: inARow(reaches) }), onPress: () => dial(number) }));
  // Android's dialog has room for three buttons, and these are the ones that count: a tap beside it closes it. Its last
  // button is the main one and lies where "Call emergency services" was a moment ago, so the first number comes there.
  const buttons = Platform.OS === 'android' ? [...(calls.length > 2 ? [] : [cancel()]), ...calls.reverse()] : [cancel(), ...calls];
  askAbout(`${tr('buddyHost.emergencyServices')}${inBrackets(countryName(place.country))}`, note, buttons);
}

/** The SOS button of a session: asks before it dials, and names the number. Where there are several, the choice is the question. */
export function askToCall(): void {
  const place = current(), { numbers, note } = local() ?? { numbers: [], note: '' }, number = numbers[0]?.number ?? ANYWHERE;
  if (place && !numbers.length) readNumbers(place.country);
  if (numbers.length > 1) { callEmergencyServices(); return; }
  askAbout(tr('buddyHost.emergencyServices'), joinSentences(tr('buddyHost.openPhoneDialerCallEmergencyServices', { number }), note), [
    cancel(), { text: tr('buddyHost.callEmergencyServices'), style: 'destructive', onPress: () => dial(number) },
  ]);
}
