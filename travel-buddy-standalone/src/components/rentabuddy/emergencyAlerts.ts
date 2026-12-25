/**
 * The alerts to the safety team that were sent from Safety Tools, from a session, or from the screens before it. They are
 * kept outside the screen: one can still be on its way when the person leaves the screen and comes back, and nobody may
 * send a second one without being told of the first. They end with the account that sent them; while nobody is known to be signed in, with the screen.
 */
import { useSyncExternalStore } from 'react';
import { ANONYMOUS_VIEWER, onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts';
import { currentAccountKey, onObservedLoginChange } from '../../services/observedOwnerSnapshot.ts'; import { formatDate, formatTime, joinDateTime } from '../../i18n/index.ts';

export interface EmergencyAlert {
  id: number;
  account: string | undefined;
  /** When the person pressed the button. */
  at: number;
  /** Undefined while the booking is being looked up, and when none was found. */
  bookingId?: string;
  /** `unknown`: no answer, or an error of the server, so it may have arrived. `failed`: it did not go out, or was refused. */
  state: 'sending' | 'sent' | 'unknown' | 'failed';
  /** What the person is told about it. */
  text: string;
}

let alerts: readonly EmergencyAlert[] = [], count = 0;
const listeners = new Set<() => void>();

function set(next: readonly EmergencyAlert[]): void {
  alerts = next;
  for (const listener of [...listeners]) listener();
}
function forget(gone: (alert: EmergencyAlert) => boolean): void {
  const left = alerts.filter((a) => !gone(a));
  if (left.length === alerts.length) return;
  count += 1; // a question that is still open was asked about another account's alerts
  set(left);
}
const ofAnotherAccount = () => forget((a) => a.account !== currentAccountKey());
onDiscoveryScopeChange(ofAnotherAccount);
onObservedLoginChange(ofAnotherAccount);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) forget((a) => !a.account?.startsWith('u:'));
  };
}

/** Rises with every alert. A question asked at another count must be asked again. */
export const alertCount = () => count;

export function alertStarted(text: string): EmergencyAlert {
  const alert: EmergencyAlert = { id: count += 1, account: currentAccountKey(), at: Date.now(), state: 'sending', text };
  set([...alerts, alert]);
  return alert;
}
export function alertChanged(id: number, change: Partial<Pick<EmergencyAlert, 'bookingId' | 'state' | 'text'>>): void {
  set(alerts.map((a) => (a.id === id ? { ...a, ...change } : a)));
}

/** The person has read that this alert may not have arrived. */
export const dismissAlert = (id: number): void => set(alerts.filter((a) => a.id !== id));

/** A later alert about the same booking arrived, so the safety team knows. */
const madeGood = (a: EmergencyAlert) => a.state !== 'sending'
  && alerts.some((b) => b.id > a.id && b.state === 'sent' && b.account === a.account && (!a.bookingId || b.bookingId === a.bookingId));

/**
 * The alerts of this account, oldest first. One that arrived is there with a known booking only when it was, or may be,
 * about it. One that is being sent, got no answer or failed is there whatever the booking of now is, until it is made good
 * or the person dismisses it.
 */
export function knownAlerts(bookingId: string | null | undefined): EmergencyAlert[] {
  const account = currentAccountKey();
  return alerts.filter((a) => a.account === account && (a.state === 'sent' ? !bookingId || !a.bookingId || a.bookingId === bookingId : !madeGood(a)));
}
/** Of those: the one to show, first what is not confirmed. */
export const alertToShow = (known: EmergencyAlert[]): EmergencyAlert | undefined =>
  known.filter((a) => a.state === 'sending').pop() ?? known.filter((a) => a.state !== 'sent').pop() ?? known.at(-1);

/** Until the booking of now is known, an alert that was sent about a booking may have been about another one. */
export const maybeEarlierBooking = (alert: EmergencyAlert, bookingId: string | null | undefined): boolean =>
  !!alert.bookingId && alert.bookingId !== bookingId;

/**
 * The same for a screen, which is drawn again when anything about them changes. Not compiled: React Compiler would keep the
 * first answer of knownAlerts for as long as the booking is the same, and the strip on the screen would stand still.
 */
export function useEmergencyAlerts(bookingId: string | null | undefined): EmergencyAlert[] {
  'use no memo';
  useSyncExternalStore(subscribe, () => alerts);
  return knownAlerts(bookingId);
}

/** "14:05", and the day too when it was another one. */
export function alertTime(at: number): string {
  const then = new Date(at), time = formatTime(then, { hour: '2-digit', minute: '2-digit' });
  return then.toDateString() === new Date().toDateString() ? time : joinDateTime(formatDate(then), time);
}

/**
 * Who is signed in now, when an alert was sent by `account`. `another` is a different person and is told nothing.
 * `nobody`: the login ended, and the person who pressed is probably still holding the phone. An alert that nobody's
 * account sent belongs to no other person.
 */
export function whoIsThere(account: string | undefined): 'same' | 'nobody' | 'another' {
  const now = currentAccountKey(), signedIn = (key: string | undefined) => !!key && key !== ANONYMOUS_VIEWER;
  if (now === account || !signedIn(account)) return 'same';
  return signedIn(now) ? 'another' : 'nobody';
}
