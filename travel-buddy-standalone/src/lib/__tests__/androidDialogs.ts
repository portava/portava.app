/**
 * Android's dialog behind Alert.alert, for tests: jest has no Android. It follows React
 * Native's own source, DialogModule.kt and AlertFragment.kt; the lines that it depends on
 * are checked in androidAlert.component.test.ts.
 */
import { jest } from '@jest/globals';
import { NativeModules, Platform } from 'react-native';

type ButtonName = 'buttonNeutral' | 'buttonNegative' | 'buttonPositive';
export type DialogConfig = { title: string; message?: string; items?: string[]; cancelable: boolean } & { [name in ButtonName]?: string };
type Answer = (action: string, key?: number) => void;
interface Dialog { config: DialogConfig; rows: string[]; answer: Answer }

const KEYS = { buttonPositive: -1, buttonNegative: -2, buttonNeutral: -3 } as const;
/** As the buttons stand below the dialog, from left to right. */
const ROW: readonly ButtonName[] = ['buttonNeutral', 'buttonNegative', 'buttonPositive'];

let open: Dialog | null = null;
const buttons = (dialog: Dialog) => ROW.filter((name) => name in dialog.config);

/** The dialogs asked for since `start`, the newest last. */
export const configs: DialogConfig[] = [];

const DialogManagerAndroid = {
  getConstants: () => ({ buttonClicked: 'buttonClicked', dismissed: 'dismissed', ...KEYS }),
  showAlert(config: DialogConfig, _onError: (error: string) => void, onAction: Answer) {
    configs.push(config);
    let answered = false;
    const before = open;
    open = {
      config,
      // With a message, even an empty one, the phone shows no list.
      rows: 'message' in config ? [] : config.items ?? [],
      // Only the first answer reaches JavaScript.
      answer: (action, key) => { if (!answered) { answered = true; onAction(action, key); } },
    };
    before?.answer('dismissed'); // there is one dialog at a time
  },
};

export const android = {
  /** The app runs on Android until jest.restoreAllMocks(). Must come before the first alert. */
  start(): void {
    jest.replaceProperty(Platform, 'OS', 'android');
    NativeModules.DialogManagerAndroid = DialogManagerAndroid;
    open = null;
    configs.length = 0;
  },
  /** What can be read and pressed now; null without a dialog. */
  shown: () => open && {
    title: open.config.title, message: open.config.message ?? null,
    rows: open.rows, buttons: buttons(open).map((name) => open!.config[name]!),
  },
  /** A tap on a row of the list or on a button. The dialog closes itself, then the app hears of it. */
  press(text: string): void {
    if (!open) throw new Error(`no dialog, so no "${text}"`);
    const dialog = open;
    const row = dialog.rows.indexOf(text);
    const name = buttons(dialog).find((one) => dialog.config[one] === text);
    if (row < 0 && !name) throw new Error(`"${text}" is not in ${JSON.stringify(android.shown())}`);
    open = null;
    dialog.answer('buttonClicked', row >= 0 ? row : KEYS[name!]);
    dialog.answer('dismissed');
  },
  /** The back button, or a tap beside the dialog. */
  leave(): void {
    if (!open?.config.cancelable) return;
    const dialog = open;
    open = null;
    dialog.answer('dismissed');
  },
};
