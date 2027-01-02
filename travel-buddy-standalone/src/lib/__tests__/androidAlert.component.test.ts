/**
 * Alert.alert on Android: every choice of a question can be reached, and so can Cancel.
 *
 * React Native's real Alert runs here in front of a model of the phone's dialog
 * (androidDialogs.ts). The CONTROL shows what is lost without it: three buttons of five are shown.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Alert, Platform, type AlertButton } from 'react-native';
import { installAndroidAlert } from '../androidAlert.ts';
import { android, configs } from './androidDialogs.ts';

const own = Alert.alert;
const APP = join(__dirname, '../../..');
let now = 1_000_000;
const later = (ms = 1000) => { now += ms; };

beforeEach(() => {
  android.start();
  jest.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => { jest.restoreAllMocks(); });

/** `n` buttons, the last of them Cancel, as every question of the app has it. */
function question(n: number, withCancel = true) {
  const buttons: Array<AlertButton & { text: string; onPress: jest.Mock }> = Array.from({ length: n }, (_, i) => (
    withCancel && i === n - 1
      ? { text: 'Cancel', style: 'cancel', onPress: jest.fn() }
      : { text: `Choice ${i + 1}`, onPress: jest.fn() }));
  return { buttons, pressed: () => buttons.flatMap(({ text, onPress }) => onPress.mock.calls.map(() => text)) };
}

it('CONTROL: React Native itself shows three buttons of five, without Cancel, and the question cannot be left', () => {
  own('Bea', undefined, question(5).buttons);
  expect(android.shown()).toEqual({ title: 'Bea', message: '', rows: [], buttons: ['Choice 1', 'Choice 2', 'Choice 3'] });
  android.leave();
  expect(android.shown()).not.toBeNull();
});

it.each(['ios', 'web'] as const)('nothing is replaced on %s', (os) => {
  jest.replaceProperty(Platform, 'OS', os);
  installAndroidAlert();
  expect(Alert.alert).toBe(own);
});

describe('installed', () => {
  beforeAll(() => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    installAndroidAlert();
    installAndroidAlert(); // a second call changes nothing
    os.restore();
  });
  afterAll(() => { Alert.alert = own; });

  it('three buttons or fewer are asked exactly as before', () => {
    const ask = (alert: typeof own, n: number, message?: string) => {
      configs.length = 0;
      const { buttons, pressed } = question(n, n > 1);
      const onDismiss = jest.fn();
      alert('Title', message, n ? buttons : undefined, { cancelable: n === 2, onDismiss });
      const config = { ...configs[0] };
      const texts = android.shown()!.buttons;
      android.press(texts.at(-1)!);
      expect(configs).toHaveLength(1);
      expect(onDismiss).not.toHaveBeenCalled();
      return { config, texts, pressed: pressed() };
    };
    for (const n of [0, 1, 2, 3]) {
      for (const message of [undefined, 'Words']) expect(ask(Alert.alert, n, message)).toEqual(ask(own, n, message));
    }
    Alert.alert('Only a title');
    expect(android.shown()).toEqual({ title: 'Only a title', message: '', rows: [], buttons: ['OK'] });
  });

  it('every button of every question can be pressed, and answers once', () => {
    for (const message of [undefined, '', 'Why?']) {
      for (const withCancel of [true, false]) {
        for (let n = 1; n <= 12; n += 1) {
          for (let i = 0; i < n; i += 1) {
            const { buttons, pressed } = question(n, withCancel);
            const onDismiss = jest.fn();
            Alert.alert('Title', message, buttons, { onDismiss });
            const { text } = buttons[i];
            if (![...android.shown()!.rows, ...android.shown()!.buttons].includes(text)) { android.press('Choose…'); later(); }
            else later();
            android.press(text);
            expect(pressed()).toEqual([text]);
            expect(android.shown()).toBeNull();
            expect(onDismiss).not.toHaveBeenCalled();
          }
        }
      }
    }
  });

  it('without a message all choices are there at once, in their order, with Cancel below', () => {
    Alert.alert('Bea', undefined, question(5).buttons);
    expect(android.shown()).toEqual({ title: 'Bea', message: null, rows: ['Choice 1', 'Choice 2', 'Choice 3', 'Choice 4'], buttons: ['Cancel'] });
  });

  it('a message is shown first and leads to the list; Cancel is there both times', () => {
    const { buttons, pressed } = question(6);
    Alert.alert('Share with…', 'Choose a contact to share your approximate area with.', buttons);
    expect(android.shown()).toEqual({ title: 'Share with…', message: 'Choose a contact to share your approximate area with.', rows: [], buttons: ['Cancel', 'Choose…'] });
    android.press('Cancel');
    expect([pressed(), android.shown()]).toEqual([['Cancel'], null]);

    Alert.alert('Share with…', 'Choose a contact to share your approximate area with.', buttons);
    android.press('Choose…');
    expect(android.shown()).toEqual({ title: 'Share with…', message: null, rows: ['Choice 1', 'Choice 2', 'Choice 3', 'Choice 4', 'Choice 5'], buttons: ['Cancel'] });
    later();
    android.press('Cancel');
    expect([pressed(), android.shown()]).toEqual([['Cancel', 'Cancel'], null]);
  });

  it('Cancel is the last button of that kind, wherever it stands, and a button without words still has a name', () => {
    const cancel = jest.fn();
    Alert.alert('Title', undefined, [{ style: 'cancel', onPress: cancel }, { text: 'A' }, { text: 'B' }, {}]);
    expect(android.shown()).toMatchObject({ rows: ['A', 'B', 'OK'], buttons: ['Cancel'] });
    later();
    android.press('Cancel');
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('leaving is heard once, and only when the whole question is left', () => {
    const { buttons, pressed } = question(5);
    const onDismiss = jest.fn();
    const ask = (message?: string) => Alert.alert('Title', message, buttons, { cancelable: true, onDismiss });

    ask('Why?');
    android.leave();
    expect([android.shown(), onDismiss.mock.calls.length]).toEqual([null, 1]);

    ask('Why?');
    android.press('Choose…');
    expect(onDismiss).toHaveBeenCalledTimes(1);
    android.leave();
    expect([android.shown(), onDismiss.mock.calls.length]).toEqual([null, 2]);

    ask();
    android.leave();
    expect([android.shown(), onDismiss.mock.calls.length]).toEqual([null, 3]);
    expect(pressed()).toEqual([]);
  });

  it('a question that may not be left by a tap beside it stays, in both steps', () => {
    Alert.alert('Title', 'Why?', question(5).buttons);
    android.leave();
    expect(android.shown()?.message).toBe('Why?');
    android.press('Choose…');
    android.leave();
    expect(android.shown()?.rows).toHaveLength(4);
  });

  it('the second tap of a double tap chooses nobody: the list comes again and waits', () => {
    const { buttons, pressed } = question(5);
    const onDismiss = jest.fn();
    Alert.alert('Share with…', 'Choose a contact.', buttons, { onDismiss });
    android.press('Choose…');
    const list = android.shown();
    for (const text of ['Choice 3', 'Cancel']) {
      later(150);
      android.press(text);
      expect(pressed()).toEqual([]);
      expect(android.shown()).toEqual(list);
    }
    later();
    android.press('Choice 3');
    expect([pressed(), android.shown(), onDismiss.mock.calls.length]).toEqual([['Choice 3'], null, 0]);
  });

  it('a notice that takes the place of the list ends the question', () => {
    const { buttons, pressed } = question(5);
    const onDismiss = jest.fn();
    Alert.alert('Title', undefined, buttons, { onDismiss });
    Alert.alert('Signed out');
    expect([onDismiss.mock.calls.length, pressed(), android.shown()?.title]).toEqual([1, [], 'Signed out']);
  });
});

it('the root of the app installs it', () => {
  expect(readFileSync(join(APP, 'app/_layout.tsx'), 'utf8')).toMatch(/^installAndroidAlert\(\);$/m);
});

it('the phone\'s dialog is still the one that is modelled here', () => {
  const source = (name: string) => readFileSync(join(APP, 'node_modules/react-native/ReactAndroid/src/main/java/com/facebook/react/modules/dialog', name), 'utf8');
  const [module, dialog] = [source('DialogModule.kt'), source('AlertFragment.kt')];
  expect(module).toContain('KEY_ITEMS: String = "items"');
  expect(module).toContain('itemsArray[i] = items.getString(i)');
  expect(module).toContain('callback.invoke(ACTION_BUTTON_CLICKED, which)');
  expect(module).toContain('callback.invoke(ACTION_DISMISSED)');
  expect(dialog.match(/builder\.setItems\(arguments\.getCharSequenceArray\(ARG_ITEMS\), fragment\)/g)).toHaveLength(2);
  expect(dialog.match(/if \(arguments\.containsKey\(ARG_MESSAGE\)\) \{\s*builder\.setMessage/g)).toHaveLength(2);
});
