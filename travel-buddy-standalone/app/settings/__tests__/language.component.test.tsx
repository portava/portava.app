/**
 * The language screen on a fake phone: what is stored, what the phone is told and whether the app restarts.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import LanguageScreen from '../language';
import { loadCatalog } from '../../../src/i18n/loadCatalog.ts';
import { setActiveLocale } from '../../../src/i18n/core.ts'; import { APP_LOCALES } from '../../../src/i18n/locales.ts';
import { phone, resetPhone } from '../../../src/i18n/testing/fakePhone.ts';
import { SecureStoreAdapter } from '../../../src/lib/secureStore.ts';
import { duringLogin, sessionStorageFor } from '../../../src/lib/signInPersistence.ts';

jest.mock('expo-localization', () => require('../../../src/i18n/testing/fakePhone.ts').localization());
jest.mock('expo-file-system', () => require('../../../src/i18n/testing/fakePhone.ts').fileSystem());
jest.mock('expo-secure-store', () => require('../../../src/i18n/testing/fakePhone.ts').secureStore());
jest.mock('expo', () => require('../../../src/i18n/testing/fakePhone.ts').expo());
jest.mock('react-native/Libraries/ReactNative/I18nManager', () => require('../../../src/i18n/testing/fakePhone.ts').i18nManager());
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
let mockAuthed = false;
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: mockAuthed }),
}));

const stored = (choice: string, restartedInto: string | null = null) => JSON.stringify({ choice, restartedInto });
const picked = () => ['phone', ...APP_LOCALES].filter((option) => within(screen.getByTestId(`language-${option}`)).queryByTestId('icon-Check'));
const locked = () => screen.getByTestId('language-en').props.accessibilityState.disabled === true;
const questions = () => jest.mocked(Alert.alert).mock.calls;
const pick = (option: string) => fireEvent.press(screen.getByTestId(`language-${option}`));
/** Answers the last question with its button: 0 is Cancel. */
const answer = async (button: number) => { await act(async () => { questions().at(-1)![2]![button].onPress?.(); }); };

beforeEach(() => {
  jest.useFakeTimers();
  mockAuthed = false;
  resetPhone();
  setActiveLocale('en', null);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(router, 'push').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); setActiveLocale('en', null); });

it('names what the phone gives, every language by its own name, and the translations nobody has checked', async () => {
  resetPhone({ tags: ['de-DE', 'vi-VN'] });
  await render(<LanguageScreen />);
  expect(within(screen.getByTestId('language-phone')).getByText('On this phone: Tiếng Việt')).toBeTruthy();
  // A mark before the Arabic name makes its line begin at the left, like the others.
  for (const name of ['English', 'Tiếng Việt', '\u200eالعربية', '한국어', '简体中文', 'Español', 'Português (Brasil)', 'Français', '日本語', 'ไทย']) expect(screen.getByText(name)).toBeTruthy();
  const note = 'Translated by a machine. Not yet checked by a native speaker.';
  expect(APP_LOCALES.filter((option) => !within(screen.getByTestId(`language-${option}`)).queryByText(note))).toEqual(['en']);
  expect(picked()).toEqual(['phone']);
});

it('asks before it restarts, in both languages, and Cancel changes nothing', async () => {
  await render(<LanguageScreen />);
  await pick('ar');
  const [title, message, buttons] = questions()[0];
  expect(title).toBe('Change to العربية?');
  expect(message).toContain('Portava restarts. Anything you have not sent or saved is lost, such as text you are writing or a voice message that is waiting to be sent.');
  expect(message).toContain('أو رسالة صوتية في انتظار الإرسال');
  expect(buttons!.map((button) => button.text)).toEqual(['Cancel / إلغاء', 'Restart / إعادة التشغيل']);
  await answer(0);
  expect([phone.file, phone.forceRTL, phone.reloads, picked()]).toEqual([null, false, 0, ['phone']]);
});

it('gives a phone in Traditional Chinese no Simplified Chinese by itself, and restarts into it for who chooses it', async () => {
  resetPhone({ tags: ['zh-Hant-TW', 'en-TW'] });
  await render(<LanguageScreen />);
  expect(within(screen.getByTestId('language-phone')).getByText('On this phone: English')).toBeTruthy();
  await pick('zh');
  expect([questions()[0][0], questions()[0][2]!.map((button) => button.text)]).toEqual(['Change to 简体中文?', ['Cancel / 取消', 'Restart / 重新启动']]);
  await answer(1);
  expect(JSON.parse(phone.file!)).toMatchObject({ choice: 'zh', restartedInto: 'zh' });
  expect([phone.forceRTL, phone.reloads]).toEqual([false, 1]);
});

it('stores the choice, tells the phone the direction and restarts', async () => {
  await render(<LanguageScreen />);
  await pick('ar');
  await answer(1);
  expect(JSON.parse(phone.file!)).toMatchObject({ choice: 'ar', restartedInto: 'ar' });
  expect([phone.allowRTL, phone.forceRTL, phone.reloads]).toEqual([true, true, 1]);
  expect(locked()).toBe(true); // nothing else can be chosen on the way out
  await pick('vi');
  expect(questions()).toHaveLength(1);
});

it('says plainly, in both languages, when the restart would end the login, and restarts only for somebody who agrees', async () => {
  const storage = sessionStorageFor(SecureStoreAdapter);
  await duringLogin(false, () => storage.setItem('sb-auth-token', 'the login'));
  phone.secure = 'locked';
  await render(<LanguageScreen />);
  await pick('vi');
  await answer(1);
  const [title, message, buttons] = questions()[1];
  expect([title, buttons!.map((button) => button.text)]).toEqual(['You will have to sign in again', ['Cancel / Hủy', 'Restart / Khởi động lại']]);
  expect(message).toContain('You will have to sign in again afterwards.');
  expect(message).toContain('Sau đó bạn sẽ phải đăng nhập lại.');
  await answer(0);
  expect([phone.file, phone.reloads, picked(), locked()]).toEqual([null, 0, ['phone'], false]);
  await pick('vi');
  await answer(1);
  await answer(1);
  expect([JSON.parse(phone.file!).choice, phone.reloads]).toEqual(['vi', 1]);
  await storage.removeItem('sb-auth-token');
});

it.each(['full', 'forgetful'] as const)('says so when the choice cannot be saved (%s phone), and changes nothing', async (disk) => {
  resetPhone({ file: stored('en'), disk });
  await render(<LanguageScreen />);
  await pick('ar');
  await answer(1);
  expect(questions().at(-1)![0]).toBe('Language not changed');
  expect([phone.file, phone.allowRTL, phone.forceRTL, phone.reloads, picked(), locked()]).toEqual([stored('en'), true, false, 0, ['en'], false]);
});

it.each([['refuses', true], ['does not come back from', false]])('says that the choice shows at the next start when the phone %s the restart', async (_how, refusesReload) => {
  resetPhone({ refusesReload });
  await render(<LanguageScreen />);
  await pick('vi');
  await answer(1);
  await act(async () => { jest.advanceTimersByTime(10_000); });
  expect(questions().at(-1)!.slice(0, 2)).toEqual(['Language saved', 'Close Portava completely and open it again to see it in Tiếng Việt.']);
  expect([JSON.parse(phone.file!).choice, picked(), locked()]).toEqual(['vi', ['vi'], false]);
});

it('neither asks nor restarts when the choice changes nothing on the screen', async () => {
  await render(<LanguageScreen />);
  await pick('en');
  expect(questions()).toHaveLength(0);
  expect([JSON.parse(phone.file!).choice, phone.reloads, picked()]).toEqual(['en', 0, ['en']]);
  expect(phone.allowRTL).toBe(false); // so that English stays left to right if the phone changes to Arabic later
});

it('can be used in a language that runs right to left, back to the language of the phone', async () => {
  resetPhone({ tags: ['vi-VN'], file: stored('ar'), layoutRTL: true, forceRTL: true });
  setActiveLocale('ar', loadCatalog('ar'));
  await render(<LanguageScreen />);
  expect(screen.getByText('لغة التطبيق')).toBeTruthy();
  for (const name of ['\u200fEnglish', '\u200fTiếng Việt', 'العربية']) expect(screen.getByText(name)).toBeTruthy();
  await pick('phone');
  expect(questions()[0][1]).toContain('Portava sẽ khởi động lại.');
  await answer(1);
  expect([JSON.parse(phone.file!).choice, phone.allowRTL, phone.forceRTL, phone.reloads]).toEqual(['phone', false, false, 1]);
});

it('works without an account, and points to the language of posts only for somebody who has one', async () => {
  const { rerender } = await render(<LanguageScreen />);
  expect(screen.queryByTestId('to-content-language')).toBeNull();
  mockAuthed = true;
  await rerender(<LanguageScreen />);
  await fireEvent.press(screen.getByTestId('to-content-language'));
  expect(router.push).toHaveBeenCalledWith('/profile/edit/content-language');
});
