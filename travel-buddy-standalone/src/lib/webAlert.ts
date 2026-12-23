/**
 * Alert.alert in a browser. react-native-web's own is an empty function, so a
 * question asked with it was never seen there and its act could not be done:
 * "I need help" in a circle, report, block, leave.
 *
 * `installWebAlert` is called once, by app/_layout.tsx. From then on Alert.alert
 * puts the question into this queue and components/WebAlertHost.tsx, mounted at the
 * root, draws it. On a phone nothing is replaced.
 */
import { Alert, Platform, type AlertButton, type AlertOptions } from 'react-native';
import { ANONYMOUS_VIEWER, onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';
import { currentAccountKey, onObservedLoginChange } from '../services/observedOwnerSnapshot.ts';

export interface WebAlertQuestion {
  readonly id: number;
  readonly title: string;
  readonly message: string;
  readonly buttons: readonly AlertButton[];
  readonly options: AlertOptions;
  /** The account that was signed in when it was asked, or none. */
  readonly account: string | null;
}

/** Oldest first: each is asked when the one before it has been answered. */
let waiting: readonly WebAlertQuestion[] = [];
let lastId = 0;
let installed = false;
const listeners = new Set<() => void>();

function change(next: readonly WebAlertQuestion[]): void {
  waiting = next;
  for (const listener of [...listeners]) listener();
}

const signedIn = (): string | null => {
  const account = currentAccountKey();
  return account && account !== ANONYMOUS_VIEWER ? account : null;
};

const ask: typeof Alert.alert = (title, message, buttons, options) => {
  change([...waiting, {
    id: ++lastId,
    title: title ?? '',
    message: message ?? '',
    // As on a phone: without buttons of its own a notice has one, "OK".
    buttons: buttons?.length ? buttons : [{ text: 'OK' }],
    options: options ?? {},
    account: signedIn(),
  }]);
};

/**
 * Somebody else has signed in, as from another tab: what the earlier account was asked or told is
 * not theirs to read. Those questions go, and no button is pressed for anybody. A caller that waits
 * for the answer hears it in `onDismiss`. Signing out alone takes nothing away, because the same
 * person must still read what became of a call for help.
 */
function endOtherAccountsQuestions(): void {
  const now = signedIn();
  const theirs = now ? waiting.filter(({ account }) => account && account !== now) : [];
  if (!theirs.length) return;
  change(waiting.filter((question) => !theirs.includes(question)));
  for (const { options } of theirs) {
    try { options.onDismiss?.(); } catch (error) { console.error('[webAlert] onDismiss failed', error); }
  }
}

export function installWebAlert(): void {
  if (Platform.OS !== 'web' || installed) return;
  installed = true;
  Alert.alert = ask;
  onDiscoveryScopeChange(endOtherAccountsQuestions);
  onObservedLoginChange(endOtherAccountsQuestions);
}

/** Whether Alert.alert shows something in this browser. */
export const webAlertInstalled = (): boolean => installed;

export function onWebAlertChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const currentWebAlert = (): WebAlertQuestion | null => waiting[0] ?? null;

/** Takes the question away, then runs what was chosen. A second press on the same question does nothing. */
export function answerWebAlert(question: WebAlertQuestion, act?: (() => unknown) | null): void {
  if (waiting[0] !== question) return;
  change(waiting.slice(1));
  act?.();
}
