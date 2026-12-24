/**
 * The screen for a new Memory in the other languages of the app: a person fills it in and creates the Memory. The
 * screen speaks their language, and the server gets exactly what it gets from an English phone. Only `fetch` is faked.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';

// NOTE: intentional stub — the screen uses only `router`; requireActual pulls expo-router's native navigation runtime.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() } }));
// NOTE: intentional stub — only the insets hook is used; the real module needs native safe-area measurement.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — apiToken reaches the Supabase auth session, which this suite does not exercise.
jest.mock('../../../src/services/apiToken.ts', () => ({ freshToken: async () => 'test-token' }));
// NOTE: intentional stub — the real hook opens the native image library.
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({
  useMediaPicker: () => ({
    pickMedia: async () => [{ uri: 'file:///one.jpg', mimeType: 'image/jpeg', type: 'image' }, { uri: 'file:///two.jpg', mimeType: 'image/jpeg', type: 'image' }],
  }),
}));
// NOTE: intentionally exhaustive — GlobalPlacePicker pulls native location modules. The stand-in picks Hoi An, as stored.
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => {
  const R = require('react');
  const { Pressable } = require('react-native');
  const place = { id: 'place-hoi-an', displayName: 'Hoi An, Vietnam', name: 'Hoi An', city: 'Hoi An', country: 'Vietnam', lat: 15.88, lng: 108.33, type: 'city' };
  return {
    GlobalPlacePicker: ({ visible, onSelect, onClose }: { visible: boolean; onSelect: (p: object) => void; onClose: () => void }) =>
      (visible ? R.createElement(Pressable, { testID: 'pick-hoi-an', onPress: () => { onSelect(place); onClose(); } }) : null),
  };
});

const NEW_ID = '44444444-4444-4444-8444-444444444444';
const TYPES = ['PLACE', 'PERSON', 'MOMENT', 'EPISODE', 'TRIP', 'EVENT', 'MILESTONE', 'CREW', 'DISCOVERY', 'ROUTE', 'EXPERIENCE', 'FIRST', 'REUNION'];
const SENT = {
  title: 'Đèn lồng', caption: null, visibility: 'friends_only', state: 'published', memoryType: 'REUNION', locationPrecision: 'city',
  placeId: 'place-hoi-an', placeDisplayNameAtOccurrence: 'Hoi An', locationCity: 'Hoi An', locationCountry: 'Vietnam', locationLat: 15.88, locationLng: 108.33,
  canonicalLocationId: null, tripId: null, eventId: null, startsAt: null, endsAt: null, taggedUserIds: [],
};
const WORDS = {
  vi: {
    heading: 'Kỷ niệm mới', audience: 'Ai có thể xem?', reunion: 'Hội ngộ', noType: 'Chưa chọn: sẽ được lưu là Khoảnh khắc.', place: 'Hoi An, Việt Nam',
    alert: ['Đã tạo kỷ niệm', '1/2 ảnh chưa tải lên được. Hãy thêm lại các ảnh đó từ kỷ niệm.'],
  },
  ar: {
    heading: 'ذكرى جديدة', audience: 'من يمكنه مشاهدة هذا؟', reunion: 'لقاء بعد غياب', noType: 'لم يتم الاختيار: سيكون نوعها عند الحفظ \u2068لحظة\u2069.', place: 'Hoi An, فيتنام',
    alert: ['تم إنشاء الذكرى', 'تعذّر رفع 1 من أصل صورتين. يُرجى إضافة ما لم يُرفع مجددًا من صفحة الذكرى.'],
  },
};

/** The Memory routes. The second photo is refused. Returns what was sent to create the Memory. */
function serve(): unknown[] {
  const created: unknown[] = [];
  let photos = 0;
  const answer = (status: number, body: object) => ({ ok: status < 300, status, json: async () => body, blob: async () => ({}) });
  global.fetch = jest.fn(async (url: string, init: { body?: string } = {}) => {
    const path = url.replace('https://api.test/api', '');
    if (path === '/memory-types') return answer(200, { enabled: true, types: TYPES, defaultType: 'MOMENT' });
    if (path === '/memories') { created.push(JSON.parse(init.body!)); return answer(201, { memory: { id: NEW_ID } }); }
    if (path === '/media/upload') return answer(200, { url: 'https://sb.test/post-media/u/1.jpg' });
    if (path === `/memories/${NEW_ID}/items`) return ++photos === 2 ? answer(500, { error: 'db_error' }) : answer(201, { item: { id: 'item-1' } });
    return answer(200, {});
  }) as unknown as typeof fetch;
  return created;
}

describe.each(['en', 'vi', 'ar'] as const)('a new Memory in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    Screen: (require('../new.tsx') as typeof import('../new.tsx')).default,
    router: (require('expo-router') as { router: { replace: jest.Mock } }).router,
    Alert: (require('react-native') as typeof import('react-native')).Alert,
  }));
  const saved = { fetch: global.fetch, base: process.env.EXPO_PUBLIC_API_BASE_URL };
  beforeEach(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; });
  afterEach(() => { global.fetch = saved.fetch; process.env.EXPO_PUBLIC_API_BASE_URL = saved.base; });

  it('is asked for in that language and sent as in English', async () => {
    const { Screen, router, Alert, render, screen, fireEvent, waitFor, englishOnScreen } = app();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const created = serve();
    await render(<Screen />);
    await screen.findByTestId('memory-type-picker');
    if (locale !== 'en') {
      const words = WORDS[locale];
      for (const text of [words.heading, words.audience, words.reunion, words.noType]) expect(screen.getByText(text)).toBeTruthy();
      expect(englishOnScreen('memories')).toEqual([]);
    }

    await fireEvent.changeText(screen.getByTestId('memory-create-title'), 'Đèn lồng');
    await fireEvent.press(screen.getByTestId('memory-create-add-photos'));
    await screen.findByTestId('memory-create-photo-1');
    await fireEvent.press(screen.getByTestId('memory-create-location-row'));
    await fireEvent.press(screen.getByTestId('pick-hoi-an'));
    await fireEvent.press(await screen.findByTestId('memory-create-precision-city'));
    await fireEvent.press(screen.getByTestId('memory-type-REUNION'));
    await fireEvent.press(screen.getByTestId('memory-create-visibility-friends_only'));
    if (locale !== 'en') {
      expect(screen.getByText(WORDS[locale].place)).toBeTruthy();
      expect(englishOnScreen('memories')).toEqual([]);
    }

    await fireEvent.press(screen.getByTestId('memory-create-submit'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/memory/${NEW_ID}`));
    expect(created).toEqual([SENT]);
    expect(alert.mock.calls.map(([title, message]) => [title, message])).toEqual([
      locale === 'en' ? ['Memory created', "1 of 2 photos didn't upload. Add them again from the Memory."] : WORDS[locale].alert,
    ]);
  });
});
