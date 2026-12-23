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

export interface WebAlertQuestion {
  readonly id: number;
  readonly title: string;
  readonly message: string;
  readonly buttons: readonly AlertButton[];
  readonly options: AlertOptions;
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

const ask: typeof Alert.alert = (title, message, buttons, options) => {
  change([...waiting, {
    id: ++lastId,
    title: title ?? '',
    message: message ?? '',
    // As on a phone: without buttons of its own a notice has one, "OK".
    buttons: buttons?.length ? buttons : [{ text: 'OK' }],
    options: options ?? {},
  }]);
};

export function installWebAlert(): void {
  if (Platform.OS !== 'web' || installed) return;
  installed = true;
  Alert.alert = ask;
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
