/**
 * Creating an event in Vietnamese and in Arabic. The form shows a known category and a country in the reader's words,
 * takes them back in those words, and sends what the English app sends: the Events tab filters by the stored "Food", and
 * countries are stored by their English names. Everything is real but the network and the phone.
 */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';

// NOTE: intentionally exhaustive — the screen is drawn from fixed data, so nothing may load, open or be sent.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ draftId: 'd1' }), usePathname: () => '/events/create',
}));
// NOTE: as above
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: as above
jest.mock('../../../src/lib/supabase', () => ({
  isSupabaseConfigured: true, authedClient: () => null,
  supabase: { auth: {
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: jest.fn() } } }),
    getSession: async () => ({ data: { session: { access_token: 'tok', expires_at: Math.floor(Date.now() / 1000) + 3600 } } }),
    refreshSession: async () => ({ data: { session: { access_token: 'tok' } } }),
  } },
}));
// NOTE: as above
jest.mock('../../../src/components/ui/KeyboardSafeView', () => ({
  KeyboardSafeScrollView: ({ children }: { children: React.ReactNode }) => { const { View } = require('react-native'); return <View>{children}</View>; },
}));
// NOTE: as above
jest.mock('../../../src/context/FeatureFlagsContext', () => ({ useFeatureFlags: () => ({ isEnabled: () => false, isLivePlacesEnabled: () => false, loading: false }) }));
// NOTE: as above
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({ useMediaPicker: () => ({ pickMedia: jest.fn(async () => null), pickerElement: null }) }));

const DRAFT = {
  id: 'd1', title: 'Rooftop', category: 'Music', startsAt: '2030-06-07T20:00:00.000Z', city: 'Da Nang', country: 'Vietnam', visibility: 'public',
  ageMin: 18, ageMax: 35, trustScoreMin: 60, verifiedOnly: true, priceType: 'free', chatEnabled: true, waitlistEnabled: true, updatedAt: '2030-06-01T00:00:00.000Z',
};
const WORDS = {
  en: { country: 'Vietnam', typedCountry: 'Thailand', category: 'Music', typedCategory: 'Food', next: 'Next', back: 'Back', publish: 'Publish event', preview: [] },
  vi: {
    country: 'Việt Nam', typedCountry: 'thái lan', category: 'Âm nhạc', typedCategory: 'ẩm thực', next: 'Tiếp', back: 'Quay lại', publish: 'Đăng sự kiện',
    preview: ['Xem trước', 'Âm nhạc', 'Tối đa 12 người tham dự', 'Từ 18 tuổi · Điểm tin cậy từ 60 · Chỉ người đã xác minh'],
  },
  ar: {
    country: 'فيتنام', typedCountry: 'تايلاند', category: 'الموسيقى', typedCategory: 'طعام', next: 'التالي', back: 'رجوع', publish: 'نشر الفعالية',
    preview: ['معاينة', 'الموسيقى', 'الحد الأقصى: 12 مشاركًا', 'العمر: 18 فأكثر · الثقة: 60 فأكثر · للموثّقين فقط'],
  },
};
const answer = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

describe.each(['en', 'vi', 'ar'] as const)('creating an event in %s', (locale) => {
  const words = WORDS[locale];
  const app = inLanguage(locale, () => ({
    Create: (require('../create/index.tsx') as typeof import('../create/index.tsx')).default,
    ...require('../../../src/i18n/index.ts') as typeof import('../../../src/i18n/index.ts'),
  }));
  let draft: Record<string, unknown>; let sent: { to: string; body: Record<string, unknown> }[];
  beforeAll(() => { process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test'; });
  beforeEach(() => {
    sent = [];
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const { pathname } = new URL(url, 'http://api.test');
      if (!pathname.startsWith('/api/events/drafts/d1')) return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
      if (init?.method) sent.push({ to: `${init.method} ${pathname}`, body: JSON.parse(String(init.body)) });
      return answer(pathname.endsWith('/publish') ? { id: 'event-1' } : { ...draft, id: 'd1' });
    }) as unknown as typeof fetch;
  });

  it('takes a category and a country in the words of the reader and sends the stored ones', async () => {
    draft = DRAFT; // without a place, so the form opens at that step
    const { Create, render, screen, fireEvent, waitFor } = app();
    await render(<Create />);
    const country = await screen.findByDisplayValue(words.country);
    await fireEvent.press(screen.getByText(words.next));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ to: 'PATCH /api/events/drafts/d1', body: { category: 'Music', country: 'Vietnam' } }); // nobody touched them
    await fireEvent.press(screen.getByText(words.back));
    await fireEvent.changeText(screen.getByDisplayValue(words.country), words.typedCountry);
    expect(country).toBeTruthy();
    for (const _step of ['datetime', 'basics']) await fireEvent.press(screen.getByText(words.back));
    await fireEvent.changeText(screen.getByDisplayValue(words.category), words.typedCategory);
    await fireEvent.press(screen.getByText(words.next));
    await waitFor(() => expect(sent.at(-1)!.body).toMatchObject({ category: 'Food', country: 'Thailand' }));
  });

  it('shows the finished event in this language and publishes it as the English app does', async () => {
    draft = { ...DRAFT, locationName: 'Sky Bar', maxAttendees: 12 };
    const { Create, render, screen, fireEvent, waitFor, withoutMarks, englishOnScreen } = app();
    await render(<Create />);
    const publish = await screen.findByText(words.publish);
    for (const text of words.preview) expect(screen.getByText(text, { normalizer: withoutMarks })).toBeTruthy();
    if (locale !== 'en') expect(englishOnScreen('events')).toEqual([]);
    await fireEvent.press(publish);
    await waitFor(() => expect(sent.at(-1)?.to).toBe('POST /api/events/drafts/d1/publish'));
    expect(sent.at(-1)!.body).toEqual({
      title: 'Rooftop', category: 'Music', startsAt: '2030-06-07T20:00:00.000Z', locationName: 'Sky Bar', city: 'Da Nang', country: 'Vietnam', maxAttendees: 12,
      rsvpOptions: ['going', 'maybe', 'interested', 'cant_go'], ageMin: 18, ageMax: 35, trustScoreMin: 60, verifiedOnly: true, visibility: 'public',
      chatEnabled: true, waitlistEnabled: true, priceType: 'free', showHeaderPublicly: true, publishNow: true,
    });
  });
});
