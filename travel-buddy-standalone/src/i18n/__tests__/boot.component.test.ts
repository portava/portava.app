/**
 * Whole starts of the app on a fake phone, through the entry file that package.json names. Only the phone and the
 * screens are stand-ins; the screens note what they see while their module loads.
 */
import { beginRun, goTo, phone, resetPhone } from '../testing/fakePhone.ts';

jest.mock('expo-localization', () => require('../testing/fakePhone.ts').localization());
jest.mock('expo-file-system', () => require('../testing/fakePhone.ts').fileSystem());
jest.mock('expo', () => require('../testing/fakePhone.ts').expo());
jest.mock('react-native/Libraries/ReactNative/I18nManager', () => require('../testing/fakePhone.ts').i18nManager());
jest.mock('react-native/Libraries/AppState/AppState', () => require('../testing/fakePhone.ts').appState());

let mockScreensSaw: { title: string; rtl: boolean; date: string; time: string; stamp: object; typed: string } | null;
jest.mock('expo-router/entry', () => {
  const { tr, isRTL, formatDate, formatTime, asTyped } = require('../index.ts');
  const { StyleSheet } = require('react-native');
  const day = new Date(2026, 11, 24, 18, 5);
  mockScreensSaw = {
    title: tr('settings.title'), rtl: isRTL(),
    date: formatDate(day, { day: 'numeric', month: 'short', year: 'numeric' }), time: formatTime(day),
    typed: asTyped(12.5), stamp: StyleSheet.create({ stamp: { fontFamily: 'Courier', letterSpacing: 3 } }).stamp,
  };
  return {};
});

const entry = `../../../${(require('../../../package.json') as { main: string }).main}`;
const saved = { fetch: globalThis.fetch };
async function start(appState?: 'active' | 'background') {
  beginRun(appState);
  mockScreensSaw = null;
  jest.resetModules();
  require(entry);
  await Promise.resolve(); // a restart is asked for without waiting for it
  return mockScreensSaw!;
}
/** The app goes there, and has looked for what a restart would cut off. */
async function go(where: 'active' | 'background') {
  goTo(where);
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}
const choice = (locale: string) => JSON.stringify({ choice: locale, restartedInto: null });

beforeEach(() => { resetPhone(); });
afterEach(() => { globalThis.fetch = saved.fetch; });

describe('the first module of the app', () => {
  it('sets the language before the screens load: the chosen one, else the one of the phone, else English', async () => {
    phone.tags = ['fr-FR', 'vi-VN'];
    expect((await start()).title).toBe('Cài đặt');
    phone.file = choice('ar');
    expect(await start()).toMatchObject({ title: 'الإعدادات', rtl: true });
    resetPhone({ tags: ['fr-FR'] });
    expect(await start()).toMatchObject({ title: 'Settings', rtl: false });
  });

  it('fits the styles of the screens to the letters of the language', async () => {
    expect((await start()).stamp).toEqual({ fontFamily: 'Courier', letterSpacing: 3 });
    phone.file = choice('ar');
    expect((await start()).stamp).toEqual({});
  });

  it("writes dates like the phone's region, and times by its 12/24-hour setting", async () => {
    resetPhone({ tags: ['en-GB'], clock24: false });
    expect(await start()).toMatchObject({ date: '24 Dec 2026', time: expect.stringMatching(/^6:05\spm$/) });
    resetPhone({ tags: ['en-US'], clock24: true });
    expect(await start()).toMatchObject({ date: 'Dec 24, 2026', time: '18:05' });
  });

  it('fills number fields with the sign of the number keys, which the phone sets apart from its language', async () => {
    resetPhone({ tags: ['en-VN'], decimal: ',' });
    expect((await start()).typed).toBe('12,5');
    resetPhone({ tags: ['en-VN'] });
    expect((await start()).typed).toBe('12.5');
  });

  it('starts in English, without a restart, when nothing on the phone answers', async () => {
    resetPhone({ disk: 'broken', layoutRTL: true, forceRTL: true });
    const silent = { getLocales: () => { throw new Error('gone'); }, getCalendars: () => { throw new Error('gone'); } };
    jest.doMock('expo-localization', () => silent);
    try { expect((await start()).title).toBe('Settings'); } finally { jest.doMock('expo-localization', () => require('../testing/fakePhone.ts').localization()); }
    expect(phone.reloads).toBe(0);
  });
});

describe('the direction of the layout', () => {
  it('is right after one restart, and the next start needs none', async () => {
    resetPhone({ file: choice('ar') });
    await start();
    expect([phone.layoutRTL, phone.reloads]).toEqual([false, 1]);
    await start();
    expect([phone.layoutRTL, phone.reloads]).toEqual([true, 0]);
    await go('active');
    await start();
    expect([phone.layoutRTL, phone.reloads, phone.file]).toEqual([true, 0, choice('ar')]);
  });

  it('English on a phone in Arabic is laid out from the left, which takes both switches', async () => {
    resetPhone({ tags: ['ar-EG'], file: choice('en') });
    await start();
    await start();
    expect([phone.layoutRTL, phone.allowRTL, phone.forceRTL, phone.reloads]).toEqual([false, false, false, 0]);
  });

  it('is not worth a restart that the phone cannot remember: it could go on without end', async () => {
    resetPhone({ file: choice('ar'), disk: 'full' });
    await start();
    expect([phone.reloads, phone.file]).toEqual([0, choice('ar')]);
    expect(phone.forceRTL).toBe(true); // for the next start
  });

  it('leaves the app running when the phone refuses to restart it, and does not ask again and again', async () => {
    resetPhone({ file: choice('ar'), refusesReload: true });
    expect((await start()).title).toBe('الإعدادات');
    await go('active'); await go('active');
    expect(phone.reloads).toBe(1);
  });
});

describe('a run that began in the background', () => {
  it('is not restarted there, and once when the person opens the app', async () => {
    resetPhone({ tags: ['he-IL'] });
    expect((await start('background')).title).toBe('Settings');
    expect([phone.layoutRTL, phone.reloads, phone.allowRTL]).toEqual([true, 0, false]);
    await go('background'); // the app is still not on the screen, and its task goes on
    expect(phone.reloads).toBe(0);
    await go('active');
    expect(phone.reloads).toBe(1);
    await start();
    expect([phone.layoutRTL, phone.reloads]).toEqual([false, 0]);
  });
});

it("follows the phone's language when that was changed while the app was away", async () => {
  await start();
  await go('active');
  expect(phone.reloads).toBe(0);
  phone.tags = ['vi-VN', 'en-US'];
  await go('background');
  expect(phone.reloads).toBe(0);
  await go('active');
  expect(phone.reloads).toBe(1);
  expect((await start()).title).toBe('Cài đặt');
  expect(phone.reloads).toBe(0);
});
