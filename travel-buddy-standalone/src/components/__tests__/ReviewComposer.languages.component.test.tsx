/**
 * A review that did not go out, in every language: a slow connection is a connection problem, so the text is kept as a
 * draft and the banner says so, and an answer nobody can read is told in our own words. Through the real reviews
 * service and the real draft storage; only `fetch` is faked.
 */
import React from 'react';
import { inLanguage } from '../../i18n/testing/inLanguage.ts';

// NOTE: intentionally exhaustive — a native provider that is not there under jest.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — the two router members the screen uses.
jest.mock('expo-router', () => ({ router: { back: jest.fn() }, useLocalSearchParams: () => ({ entityType: 'place', entityId: 'place-1', entityName: 'Chợ Hàn' }) }));
jest.mock('../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../context/SessionContext.tsx'), useSession: () => ({ isAuthed: true }) }));
jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: async () => 'token' }));

const WORDS = {
  en: { stars: '5 stars', send: 'Submit Review', kept: 'Saved as draft — tap Submit to retry', error: 'Error', unsure: 'We could not confirm this. Check your connection, then look before you try again.', server: 'This place takes no reviews at the moment.' },
  vi: { stars: '5 sao', send: 'Gửi đánh giá', kept: 'Đã lưu bản nháp — chạm vào nút gửi để thử lại', error: 'Lỗi', unsure: 'Chúng tôi chưa xác nhận được việc này. Hãy kiểm tra kết nối, rồi xem lại trước khi thử lần nữa.', server: 'Địa điểm này hiện không nhận đánh giá.' },
  ar: { stars: '5 نجوم', send: 'إرسال التقييم', kept: 'تم الحفظ كمسودة — يُرجى النقر على زر الإرسال لإعادة المحاولة', error: 'خطأ', unsure: 'تعذّر علينا تأكيد ذلك. يُرجى التحقق من الاتصال، ثم مراجعة ما تم قبل إعادة المحاولة.', server: 'لا يستقبل هذا المكان تقييمات حاليًا.' },
} as const;

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

describe.each(['en', 'vi', 'ar'] as const)('a review that did not go out, in %s', (locale) => {
  const words = WORDS[locale];
  const app = inLanguage(locale, () => ({
    Screen: (require('../../../app/review/[entityType]/[entityId].tsx') as typeof import('../../../app/review/[entityType]/[entityId].tsx')).default,
    Alert: (require('react-native') as typeof import('react-native')).Alert,
    storage: require('@react-native-async-storage/async-storage') as typeof import('@react-native-async-storage/async-storage').default,
  }));

  async function sendWith(answer: () => Promise<unknown>) {
    const { Screen, Alert, storage, render, screen, fireEvent, waitFor } = app();
    await storage.clear();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) =>
      (init?.method === 'POST' ? answer() : { ok: true, status: 200, json: async () => ({ exists: false, reviewId: null }) })) as unknown as typeof fetch;
    await render(<Screen />);
    await fireEvent.press(await screen.findByRole('radio', { name: words.stars }));
    await fireEvent.press(screen.getByRole('button', { name: words.send }));
    await waitFor(() => expect(screen.getByRole('button', { name: words.send }).props.accessibilityState?.disabled).not.toBe(true));
    const said = alert.mock.calls.map((call) => call.slice(0, 2)); alert.mockRestore();
    return { said, screen, keys: await storage.getAllKeys(), read: (key: string) => storage.getItem(key) };
  }

  it('a connection that timed out keeps the review as a draft', async () => {
    const { said, screen, keys, read } = await sendWith(async () => { throw new TypeError('Network request timed out'); });
    expect(said).toEqual([]);
    expect(screen.getByText(words.kept)).toBeTruthy();
    expect(keys).toHaveLength(1);
    expect(JSON.parse((await read(keys[0]))!)).toMatchObject({ rating: 5, body: '', tags: [], anonymous: false });
  });

  it('an answer that cannot be read does not say that it arrived, and is told in our words', async () => {
    const { said, keys } = await sendWith(async () => ({ ok: true, status: 201, json: async () => { throw new SyntaxError('JSON Parse error: Unexpected character: <'); } }));
    expect(said).toEqual([[words.error, words.unsure]]);
    expect(keys).toEqual([]);
  });

  it('what the server says in the language is passed on', async () => {
    const { said } = await sendWith(async () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_payload', message: words.server }) }));
    expect(said).toEqual([[words.error, words.server]]);
  });
});
