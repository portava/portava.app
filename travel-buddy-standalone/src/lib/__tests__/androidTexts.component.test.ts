/**
 * The words Android keeps for the app are in the app's language after every start: the names of the notification
 * channels in the phone's settings, and the notice while media uploads.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ar } from '../../i18n/catalogs/ar/index.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts';
import type { Catalog } from '../../i18n/core.ts';
import { APP_LOCALES } from '../../i18n/locales.ts';

/**
 * What the phone keeps between two runs. As in Android's own PreferencesHelper, a channel that is created again takes
 * the new name. A lower importance it takes too, for good, unless the person has changed the channel; a higher one never.
 */
const mockPhone = {
  channels: new Map<string, { name: string; importance: number; setByPerson?: boolean }>(),
  uploadNotice: null as string | null,
  uploadModule: null as { setLanguageAsync?: (language: string) => Promise<void> } | null,
};
// NOTE: intentional stub — the native channel store, with the rule above.
jest.mock('expo-notifications', () => ({
  getNotificationChannelAsync: async (id: string) => mockPhone.channels.get(id) ?? null,
  setNotificationChannelAsync: async (id: string, { name, importance }: { name: string; importance: number }) => {
    const old = mockPhone.channels.get(id);
    mockPhone.channels.set(id, { ...old, name, importance: old?.setByPerson ? old.importance : Math.min(old?.importance ?? importance, importance) });
  },
  deleteNotificationChannelAsync: async (id: string) => { mockPhone.channels.delete(id); },
}));
// NOTE: intentional stub — the native modules of this phone: the notifications, and the upload module as it has it installed.
jest.mock('expo-modules-core', () => ({ requireOptionalNativeModule: (name: string) => (name === 'PortavaBackgroundUpload' ? mockPhone.uploadModule : name === 'ExpoNotificationPermissionsModule' ? {} : null) }));

const CALLS = 'incoming_calls_v2';
const LAYOVER = 'layover_return';
const OTHER = 'expo_notifications_fallback_notification_channel';
const names = () => Object.fromEntries([...mockPhone.channels].map(([id, { name }]) => [id, name]));

/** One start of the app, with what the root layout does. */
async function start(locale: 'en' | 'vi' | 'ar', os: 'android' | 'ios' = 'android') {
  jest.resetModules();
  // NOTE: intentional stub — safeNotifications.ts reads only the system.
  jest.doMock('react-native', () => ({ Platform: { OS: os } }));
  const { setActiveLocale } = require('../../i18n/core.ts') as typeof import('../../i18n/core.ts');
  setActiveLocale(locale, { en: null, vi, ar }[locale] as Catalog | null);
  await (require('../callNotificationChannel.ts') as typeof import('../callNotificationChannel.ts')).registerCallNotificationChannel();
  await (require('../androidTexts.ts') as typeof import('../androidTexts.ts')).giveAndroidOurTexts();
}

beforeEach(() => {
  mockPhone.channels.clear();
  mockPhone.uploadNotice = null;
  mockPhone.uploadModule = { setLanguageAsync: async (language) => { mockPhone.uploadNotice = language; } };
});

it('every channel the phone has takes its name in the language of the run, and nothing else of it changes', async () => {
  await start('en');
  expect(names()).toEqual({ [CALLS]: 'Incoming calls' }); // the others appear when a notification first needs them
  const { defaultReturnAlertDeps } = require('../../components/layover/layoverReturnAlerts.ts') as typeof import('../../components/layover/layoverReturnAlerts.ts');
  await defaultReturnAlertDeps.ensureUrgentChannel!();
  mockPhone.channels.set(OTHER, { name: 'Miscellaneous', importance: 6 }); // as expo-notifications makes it
  expect(names()[LAYOVER]).toBe('Layover: time to head back');
  Object.assign(mockPhone.channels.get(LAYOVER)!, { importance: 2, setByPerson: true }); // the person has switched it off

  await start('vi');
  expect(names()).toEqual({ [CALLS]: 'Cuộc gọi đến', [LAYOVER]: 'Quá cảnh: đến giờ quay lại sân bay', [OTHER]: 'Thông báo khác' });
  await start('ar');
  expect(names()).toEqual({ [CALLS]: 'المكالمات الواردة', [LAYOVER]: 'الترانزيت: وقت العودة إلى المطار', [OTHER]: 'إشعارات أخرى' });
  await start('en');
  expect(names()).toEqual({ [CALLS]: 'Incoming calls', [LAYOVER]: 'Layover: time to head back', [OTHER]: 'Miscellaneous' });
  expect([...mockPhone.channels.values()].map(({ importance }) => importance)).toEqual([7, 2, 6]);
});

it('the upload notice gets the language, and a build that has no such function starts all the same', async () => {
  await start('ar');
  expect(mockPhone.uploadNotice).toBe('ar');
  for (const installed of [{}, null, { setLanguageAsync: async () => { throw new Error('native'); } }]) {
    mockPhone.uploadModule = installed;
    await expect(start('vi')).resolves.toBeUndefined();
    expect(names()[CALLS]).toBe('Cuộc gọi đến');
  }
});

it('the upload notice has words of its own for every language of the app', () => {
  const words = readFileSync(join(__dirname, '../../../modules/portava-background-upload/android/src/main/java/com/portava/media/upload/UploadWords.kt'), 'utf8');
  expect([...words.matchAll(/^ {2}([A-Z]+)\("/gm)].map(([, name]) => name!.toLowerCase()).sort()).toEqual([...APP_LOCALES].sort());
});

it('an iPhone has no channels and no such notice: nothing is asked of it', async () => {
  await start('vi', 'ios');
  expect(names()).toEqual({});
  expect(mockPhone.uploadNotice).toBeNull();
});
