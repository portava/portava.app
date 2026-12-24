/**
 * The Memories tab of the Passport in the other languages of the app: its views, a card, and a changed audience. The
 * tab speaks the language, and the server gets exactly what it gets from an English phone. Only the network is faked.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { inLanguage } from '../../i18n/testing/inLanguage.ts';
import type { PassportMemory } from '../../services/passportStamps.ts';

jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../services/apiToken.ts'),
  freshToken: async () => (require('../../services/__tests__/observedOwnerSessionFixture.ts') as typeof import('../../services/__tests__/observedOwnerSessionFixture.ts')).observedOwnerAccessToken('owner', 's-owner'),
}));
jest.mock('../../services/collections.ts', () => ({ ...jest.requireActual('../../services/collections.ts'), checkSaved: jest.fn(async () => false) }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — these reach native camera, video and map modules; none of them is opened here.
jest.mock('expo-image-picker', () => ({}));
// NOTE: intentionally exhaustive — see above.
jest.mock('../ui/SharedVideoPlayer', () => ({ SharedVideoPlayer: () => null }));
// NOTE: intentionally exhaustive — see above.
jest.mock('../ui/MediaSourceSheet', () => ({ MediaSourceSheet: () => null }));
// NOTE: intentionally exhaustive — see above.
jest.mock('../selectors/GlobalPlacePicker', () => ({ GlobalPlacePicker: () => null }));

const memory = (over: Partial<PassportMemory>): PassportMemory => ({
  id: 'm', status: 'active', title: 'Đèn lồng', description: null, country: 'Vietnam', city: 'Hoi An', neighborhood: null, category: 'food',
  visibility: 'public', verificationLevel: 'none', sourceType: null, photoUrl: null, mediaType: null, planId: null, tripId: null,
  suggestionReason: null, earnedAt: '2026-05-12T03:00:00Z', createdAt: '2026-05-12T03:00:00Z', ...over,
} as PassportMemory);

const WORDS = {
  vi: {
    views: ['Tất cả', 'Chuyến đi', 'Địa điểm', 'Mọi người', 'Dòng thời gian', 'Bản đồ'], food: '🍜 Ẩm thực', place: 'Hoi An, Việt Nam', country: 'Việt Nam',
    month: 'Tháng 5 năm 2026', noTrip: 'Không thuộc chuyến đi nào', everyone: 'Công khai', crew: 'Nhóm', menu: 'Chế độ hiển thị của kỷ niệm',
    collapsed: 'Kỷ niệm (6)', more: '+1 kỷ niệm nữa',
  },
  ar: {
    views: ['الكل', 'الرحلات', 'الأماكن', 'الأشخاص', 'الخط الزمني', 'الخريطة'], food: '🍜 طعام', place: 'Hoi An, فيتنام', country: 'فيتنام',
    month: 'مايو 2026', noTrip: 'ليست ضمن رحلة', everyone: 'عام', crew: 'الطاقم', menu: 'ظهور الذكرى',
    collapsed: 'الذكريات (6)', more: 'ذكرى واحدة أخرى',
  },
};

describe.each(['vi', 'ar'] as const)('the Memories tab in %s', (locale) => {
  const words = WORDS[locale];
  const app = inLanguage(locale, () => ({
    ...require('../MemoriesTab.tsx') as typeof import('../MemoriesTab.tsx'),
    ...require('../../services/discoveryViewerScope.ts') as typeof import('../../services/discoveryViewerScope.ts'),
    ...require('../../services/__tests__/observedOwnerSessionFixture.ts') as typeof import('../../services/__tests__/observedOwnerSessionFixture.ts'),
  }));
  const saved = { fetch: global.fetch, base: process.env.EXPO_PUBLIC_API_BASE_URL };
  beforeEach(() => {
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
    app().setDiscoveryViewerFromSession('owner');
    app().seedObservedOwnerSession('owner', 's-owner');
  });
  afterEach(() => {
    app().disposeObservedOwnerSession();
    global.fetch = saved.fetch;
    process.env.EXPO_PUBLIC_API_BASE_URL = saved.base;
  });

  it('names its views and what is in them', async () => {
    const { MemoriesTab, render, screen, fireEvent, englishOnScreen } = app();
    await render(<MemoriesTab memories={[memory({})]} onReload={jest.fn()} />);
    for (const view of words.views) expect(screen.getByText(view)).toBeTruthy();
    for (const text of [words.food, words.place]) expect(screen.getByText(text)).toBeTruthy();
    expect(englishOnScreen('memories')).toEqual([]);

    for (const [view, heading] of [['timeline', words.month], ['trips', words.noTrip], ['places', 'Hoi An']] as const) {
      await fireEvent.press(screen.getByTestId(`memories-view-${view}`));
      expect(screen.getByTestId(new RegExp(`^memories-${view}-header-`)).props.children).toBe(heading);
      expect(englishOnScreen('memories')).toEqual([]);
    }
    expect(screen.getByText(words.country)).toBeTruthy();
  });

  it('counts the memories that a closed section leaves out', async () => {
    const { MemoriesTab, render, screen, fireEvent, englishOnScreen } = app();
    await render(<MemoriesTab collapsed memories={[1, 2, 3, 4, 5, 6].map((n) => memory({ id: `m${n}` }))} onReload={jest.fn()} />);
    await fireEvent.press(screen.getByText(words.collapsed));
    expect(screen.getByText(words.more)).toBeTruthy();
    expect(englishOnScreen('memories')).toEqual([]);
  });

  it('sends a changed audience by its code', async () => {
    const { MemoriesTab, render, screen, fireEvent, waitFor, englishOnScreen } = app();
    const request = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'm', updated: true }) }));
    global.fetch = request as unknown as typeof fetch;
    await render(<MemoriesTab memories={[memory({})]} onReload={jest.fn()} />);
    await fireEvent.press(screen.getByText(words.everyone));
    expect(await screen.findByText(words.menu)).toBeTruthy();
    expect(englishOnScreen('memories')).toEqual([]);

    await fireEvent.press(screen.getByText(words.crew));
    await waitFor(() => expect(screen.queryByText(words.menu)).toBeNull());
    const [url, init] = request.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect([url, init.method, JSON.parse(init.body)]).toEqual(['https://api.test/api/me/passport/memories/m', 'PATCH', { visibility: 'trip_crew' }]);
    expect(screen.getByText(words.crew)).toBeTruthy();
  });
});
