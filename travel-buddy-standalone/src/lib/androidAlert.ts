/**
 * Alert.alert on Android. React Native gives the phone's dialog only the first three
 * buttons, so without this file "Block", "Report event" and most reasons of a report
 * are not shown there. Where Cancel is dropped too the question cannot be left at all:
 * it does not close by a tap beside it.
 *
 * `installAndroidAlert` is called once, by app/_layout.tsx. From then on a question
 * with more than three buttons shows its choices as a list, all of them, with Cancel
 * below. It is the same native dialog, because only that lies above an open sheet.
 * Three buttons or fewer go to React Native as before; on an iPhone and in a browser
 * nothing is replaced.
 */
import { Alert, Platform, TurboModuleRegistry, type AlertButton, type AlertOptions, type TurboModule } from 'react-native'; import { tr } from '../i18n/index.ts';

/** React Native's own module behind Alert.alert, as far as it is used here. A pressed row of `items` answers with its index. */
interface DialogManager extends TurboModule {
  getConstants(): { buttonClicked: string; dismissed: string; buttonNegative: number };
  showAlert(
    config: { title: string; cancelable: boolean; items: string[]; buttonNegative?: string },
    onError: (error: string) => void,
    onAction: (action: string, key?: number) => void,
  ): void;
}

/** So many buttons fit into the phone's dialog. */
const FIT = 3;
/** For so long after the list was asked for, a press was still meant for what was there before. */
const QUIET_MS = 400;

const label = (button: AlertButton) => button.text || (button.style === 'cancel' ? tr('common.cancel') : tr('common.ok'));
let installed = false;

export function installAndroidAlert(): void {
  if (Platform.OS !== 'android' || installed) return;
  installed = true;
  const phoneAlert = Alert.alert;
  Alert.alert = (title, message, buttons, options) => {
    if (!buttons || buttons.length <= FIT) { phoneAlert(title, message, buttons, options); return; }
    const cancel = buttons.filter(({ style }) => style === 'cancel').pop();
    const choices = buttons.filter((button) => button !== cancel);
    const list = () => showList(title, choices, cancel, options);
    // One dialog holds a message or a list, not both. So the message comes first, and leads to the list.
    if (!message) list();
    else phoneAlert(title, message, [...(cancel ? [{ ...cancel, text: label(cancel) }] : []), { text: tr('common.chooseOne'), onPress: list }], options);
  };
}

function showList(title: string, choices: AlertButton[], cancel: AlertButton | undefined, options: AlertOptions | undefined): void {
  const dialogs = TurboModuleRegistry.get<DialogManager>('DialogManagerAndroid');
  if (!dialogs) return;
  const { buttonClicked, dismissed, buttonNegative } = dialogs.getConstants();
  const asked = Date.now();
  dialogs.showAlert(
    // Without `message`: with one, even an empty one, the phone leaves the list out.
    { title: title || '', cancelable: !!options?.cancelable, items: choices.map(label), ...(cancel ? { buttonNegative: label(cancel) } : {}) },
    (error) => console.warn(error),
    (action, key) => {
      if (action === dismissed) options?.onDismiss?.();
      else if (action !== buttonClicked || key === undefined) return;
      // The second tap of a double tap must not share a location with whoever stands there now: the list comes again.
      else if (Date.now() - asked < QUIET_MS) showList(title, choices, cancel, options);
      else (key === buttonNegative ? cancel : choices[key])?.onPress?.();
    },
  );
}
