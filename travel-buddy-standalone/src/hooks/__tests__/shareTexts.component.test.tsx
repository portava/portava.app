/**
 * Sharing a passport, a stamp, a safety number or one's own data: what the phone gets to send, in the language of the
 * person who sends it, without the invisible marks that tr() puts around a value in Arabic: whoever gets it may copy a part.
 * Runs the real hooks, the real screen and the real services; only the phone is replaced.
 */
import React from 'react';
import { Share } from 'react-native';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { canonicalUrl } from '../../constants/canonicalUrl.ts';
import { speaking } from '../../i18n/testing/speaking.ts';
import { SafetyNumberScreen } from '../../screens/SafetyNumberScreen.tsx';
import { downloadMyData } from '../../services/dataExport.ts';
import type { PassportStampNew } from '../../services/passportStamps.ts';
import { usePassportShare } from '../usePassportShare.ts';
import { useStampShare } from '../useStampShare.ts';

const mockShareFile = jest.fn(async (_uri: string, _options: object) => {});
// NOTE: intentional stub — the phone's share sheet for files.
jest.mock('expo-sharing', () => ({ isAvailableAsync: async () => true, shareAsync: (uri: string, options: object) => mockShareFile(uri, options) }));
// NOTE: intentional stub — the phone's file system.
jest.mock('expo-file-system/legacy', () => ({ cacheDirectory: 'file:///cache/', makeDirectoryAsync: async () => {}, writeAsStringAsync: async () => {}, deleteAsync: async () => {} }));
// NOTE: intentional stub — a configured build; nothing here asks the database.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: null }));
// NOTE: intentional stub — somebody is signed in.
jest.mock('../../services/messagingOwnerRequest.ts', () => ({
  captureMessagingOwnerRequest: () => ({ ownerId: 'u-1', sessionId: 's', isCurrent: () => true, invalidate: () => {} }), messagingOwnerToken: async () => 'token',
}));
// NOTE: intentional stub — the encryption library is native code.
jest.mock('../../lib/cryptoIdentity.ts', () => ({ getIdentityPublicKey: async () => 'key' }));
// NOTE: intentional stub — an encrypted chat with its number, without the native library.
jest.mock('../../lib/mlsSession.ts', () => ({ deriveSafetyNumberForThread: async () => '123456789012345678901234567890' }));
// NOTE: intentional stub — insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const sent = () => jest.mocked(Share.share).mock.calls;
beforeEach(() => { jest.spyOn(Share, 'share').mockReset().mockResolvedValue({ action: 'sharedAction' }); mockShareFile.mockClear(); });
afterAll(() => { jest.restoreAllMocks(); });

const stamp = (over: Partial<PassportStampNew>) => ({ id: 's1', visibility: 'public', isRevoked: false, titleOverride: null, definition: { name: 'Night Owl' }, city: 'Da Nang', country: 'Vietnam', ...over }) as PassportStampNew;

it.each([
  ['en', "@linh's Portava Passport", ["Check out @linh's Portava Passport! ✈️", '', 'Open in app: travelbuddy://passport/@linh', `View online: ${canonicalUrl('/u/linh')}`]],
  ['vi', 'Hộ chiếu Portava của @linh', ['Xem Hộ chiếu Portava của @linh nhé! ✈️', '', 'Mở trong ứng dụng: travelbuddy://passport/@linh', `Xem trên web: ${canonicalUrl('/u/linh')}`]],
  ['ar', 'جواز سفر Portava الخاص بـ @linh', ['إليك جواز سفر Portava الخاص بـ @linh! ✈️', '', 'للفتح في التطبيق: travelbuddy://passport/@linh', `للعرض على الويب: ${canonicalUrl('/u/linh')}`]],
] as const)('a passport (%s)', async (locale, title, lines) => {
  const { result } = await renderHook(() => usePassportShare('linh'));
  await speaking(locale, () => act(() => result.current.share()));
  expect(sent()).toEqual([[{ title, message: lines.join('\n') }]]);
});

it.each([
  ['en', 'linh', {}, 'Passport Stamp: Night Owl', '@linh just earned the "Night Owl" passport stamp in Da Nang! 🌍'],
  ['vi', 'linh', {}, 'Con dấu hộ chiếu: Night Owl', '@linh vừa nhận được con dấu hộ chiếu “Night Owl” ở Da Nang! 🌍'],
  ['ar', 'linh', {}, 'ختم جواز السفر: Night Owl', 'ختم جديد في جواز سفر @linh: «Night Owl» في Da Nang! 🌍'],
  // A country is stored in English and read in the language of the sender.
  ['en', null, { city: null, definition: null }, 'Passport Stamp: Vietnam', 'I just earned the "Vietnam" passport stamp in Vietnam! 🌍'],
  ['vi', null, { city: null, definition: null }, 'Con dấu hộ chiếu: Việt Nam', 'Mình vừa nhận được con dấu hộ chiếu “Việt Nam” ở Việt Nam! 🌍'],
  ['ar', null, { city: null, country: null }, 'ختم جواز السفر: Night Owl', 'حصلت للتو على ختم جواز السفر «Night Owl»! 🌍'],
  ['vi', 'linh', { city: null, country: null }, 'Con dấu hộ chiếu: Night Owl', '@linh vừa nhận được con dấu hộ chiếu “Night Owl”! 🌍'],
  // Nothing is known of it but that it is a stamp.
  ['en', null, { city: null, country: null, definition: null }, 'Passport Stamp: Stamp', 'I just earned the "a stamp" passport stamp! 🌍'],
  ['vi', null, { city: null, country: null, definition: null }, 'Con dấu hộ chiếu', 'Mình vừa nhận được con dấu hộ chiếu “một con dấu”! 🌍'],
] as const)('a stamp (%s, by %s, %j)', async (locale, username, over, title, text) => {
  const { result } = await renderHook(() => useStampShare(stamp(over as Partial<PassportStampNew>), username));
  await speaking(locale, () => act(() => result.current.share()));
  const [{ title: shownTitle, message }] = sent()[0]! as [{ title: string; message: string }];
  expect([shownTitle, message.split('\n')[0]]).toEqual([title, text]);
  // Whatever the language, both links stand at the end of their line without a mark that would become part of them.
  expect(message.match(/\S+:\/\/\S+$/gm)).toEqual(username
    ? ['travelbuddy://passport/@linh?stamp=s1', canonicalUrl('/u/linh?stamp=s1')] : ['travelbuddy://stamp/s1', canonicalUrl('/stamp/s1')]);
});

it.each([
  ['en', 'Safety number with Marta (Portava):\n1234567890\n1234567890\n1234567890'],
  ['vi', 'Mã an toàn với Marta (Portava):\n1234567890\n1234567890\n1234567890'],
  ['ar', 'رقم الأمان مع Marta (Portava):\n1234567890\n1234567890\n1234567890'], // two people compare it: not one invisible mark in it
] as const)('a safety number (%s)', async (locale, message) => {
  await render(<SafetyNumberScreen peerName="Marta" threadId="t1" onDismiss={() => {}} />);
  const button = await screen.findByLabelText('Share safety number');
  await speaking(locale, () => fireEvent.press(button));
  expect(sent()).toEqual([[{ message }]]);
});

it.each([['en', 'Your Portava data'], ['vi', 'Dữ liệu Portava của bạn'], ['ar', 'بياناتك على Portava']] as const)('the title over the file with one\'s own data (%s)', async (locale, dialogTitle) => {
  const base = process.env.EXPO_PUBLIC_API_BASE_URL;
  const realFetch = globalThis.fetch;
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ format: 'portava.personal-data-export', version: 1, userId: 'u-1', sections: [], complete: true }) })) as unknown as typeof fetch;
  try {
    expect(await speaking(locale, () => downloadMyData())).toMatchObject({ ok: true });
  } finally {
    globalThis.fetch = realFetch;
    if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  }
  expect(mockShareFile.mock.calls.map(([, options]) => options)).toEqual([expect.objectContaining({ dialogTitle })]);
});
