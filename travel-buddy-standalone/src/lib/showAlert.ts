/**
 * Alert.alert that is also seen in a browser when the app's own dialog is not
 * there. react-native-web's Alert.alert is an empty function; app/_layout.tsx puts
 * a dialog of the app in its place (webAlert.ts), so in the running app this is
 * Alert.alert, on a phone and in a browser, and both may be used. Without that
 * dialog, as in a test of one component, the browser's own question is asked.
 */
import { Alert, Platform, type AlertButton } from 'react-native';
import { webAlertInstalled, type AccountAlertOptions } from './webAlert.ts'; import { tr } from '../i18n/index.ts';

/** At most two buttons: a browser's question has only OK and Cancel. */
type Buttons = [AlertButton] | [AlertButton, AlertButton];

export function showAlert(...args: [title: string, message?: string, buttons?: Buttons, options?: AccountAlertOptions]): void {
  if (Platform.OS !== 'web' || webAlertInstalled()) { Alert.alert(...args); return; }
  if (typeof window === 'undefined') return;
  const [title, message, buttons] = args;
  const text = message ? `${title}\n${message}` : title;
  if (buttons?.length !== 2) {
    window.alert?.(text);
    buttons?.[0].onPress?.();
    return;
  }
  // The browser names its buttons itself, and "Cancel" can be the name of the act asked about ("Cancel meetup?").
  const no = buttons[0].style === 'cancel' ? 0 : 1;
  const yes = 1 - no;
  const agreed = window.confirm?.(tr('ui.okCancel', { text, text2: buttons[yes].text ?? '', text3: buttons[no].text ?? '' }));
  buttons[agreed ? yes : no].onPress?.();
}
