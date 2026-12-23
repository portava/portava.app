/**
 * Alert.alert for a screen that also runs on web, where react-native-web's
 * Alert.alert is an empty function: a question asked with it was never seen, and
 * a refusal was never told. The phone gets exactly what Alert.alert gets; the
 * browser shows its own dialog.
 */
import { Alert, Platform, type AlertButton } from 'react-native';

/** At most two buttons: a browser's question has only OK and Cancel. */
type Buttons = [AlertButton] | [AlertButton, AlertButton];

export function showAlert(...args: [title: string, message?: string, buttons?: Buttons]): void {
  if (Platform.OS !== 'web') { Alert.alert(...args); return; }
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
  const agreed = window.confirm?.(`${text}\n\nOK: ${buttons[yes].text}\nCancel: ${buttons[no].text}`);
  buttons[agreed ? yes : no].onPress?.();
}
