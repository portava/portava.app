/** Finding a Buddy in other languages: the words change, what is compared, stored and searched for does not. */
import React from 'react';
import { inLanguage } from '../../../src/i18n/testing/inLanguage.ts';

const mockParams: { of: Record<string, string> } = { of: {} };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => mockParams.of,
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useBottomInset', () => ({
  ...jest.requireActual('../../../src/hooks/useBottomInset'),
  usePlainBottomInset: () => 0,
}));
// NOTE: intentional stub — the phone's place and the place picker are not under test; the city comes with the route.
jest.mock('../../../src/context/LocationContext', () => ({ useLocationContext: () => ({ resolvedLocation: { place: { city: null }, coords: null } }) }));
// NOTE: intentional stub — see above.
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({ GlobalPlacePicker: () => null }));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  runMatch: jest.fn(), saveMatchPreferences: jest.fn(), searchBuddies: jest.fn(), rabProduct: jest.fn(),
}));

const load = () => ({
  Search: (require('../search') as typeof import('../search')).default,
  Marketplace: (require('../marketplace') as typeof import('../marketplace')).default,
  Tools: (require('../marketplace-tools') as typeof import('../marketplace-tools')).default,
  api: require('../../../src/services/rentABuddy') as jest.Mocked<typeof import('../../../src/services/rentABuddy')>,
  ...require('../../../src/i18n/index.ts') as typeof import('../../../src/i18n/index.ts'),
});

const buddy = {
  id: 'buddy-77', userId: 'user-77', displayName: 'Mai', tagline: null, bio: null, city: 'Da Nang', country: 'Vietnam', categories: ['culture', 'food'],
  languages: ['Vietnamese', 'French'], verified: true, averageRating: 4.8, reviewCount: 30, hourlyRateUsd: 22.5, status: 'active', galleryUrls: [],
};
const english = { language: 'Yes, essential', budget: '$20–$40/hr', group: '2 people', vibe: 'Low-key & chill', setting: 'Fully public only' };

const WORDS = {
  en: {
    answers: ['Yes, essential', '$20–$40/hr', '2 people', 'Low-key & chill', 'Fully public only'], relaxed: 'Flexible',
    typed: 'Vietnamese', city: 'Da Nang', kind: 'food', card: ['1 Buddy in Da Nang', 'Da Nang, Vietnam', 'CULTURE', 'Vietnamese · French', 'Pro'],
  },
  vi: {
    answers: ['Có, rất cần thiết', '20 US$–40 US$/giờ', '2 người', 'Nhẹ nhàng, thư thái', 'Chỉ ở nơi công cộng'], relaxed: 'Linh hoạt',
    typed: 'tiếng việt ', city: 'Đà Nẵng', kind: 'Ẩm thực', card: ['1 bạn đồng hành tại Da Nang', 'Da Nang, Việt Nam', 'VĂN HÓA', 'Tiếng Việt · Tiếng Pháp', 'Chuyên nghiệp'],
  },
  ar: {
    answers: ['نعم، ضروري', 'من 20 US$ إلى 40 US$ في الساعة', 'شخصان', 'هادئة ومريحة', 'في أماكن عامة فقط'], relaxed: 'مرنة',
    typed: 'اللغة الفيتنامية', city: 'دا نانغ', kind: 'الطعام', card: ['رفيق واحد في Da Nang', 'Da Nang, فيتنام', 'الثقافة', 'الفيتنامية · الفرنسية', 'محترف'],
  },
} as const;

describe.each(['en', 'vi', 'ar'] as const)('in %s', (locale) => {
  const app = inLanguage(locale, load);
  const words = WORDS[locale];
  /** What a person reads: the marks that keep a name in its direction are not to be seen, and a space is a space. */
  const read = (text: string) => app().screen.getByText(text, { normalizer: (shown) => app().withoutMarks(shown).replace(/\u00a0/g, ' ') });
  const noEnglish = () => { if (locale !== 'en') expect(app().englishOnScreen('buddy', 'buddyHost')).toEqual([]); };
  beforeEach(() => { jest.clearAllMocks(); });

  it('the quiz asks in the language and sends the same wishes as in English', async () => {
    const { Search, api, render, screen, fireEvent, tr } = app();
    mockParams.of = { city: 'Da Nang', mode: 'quiz' };
    api.saveMatchPreferences.mockResolvedValue({ ok: true, data: {} } as never);
    api.runMatch.mockResolvedValue({ ok: true, data: { results: [] } } as never);
    await render(<Search />);
    for (const answer of words.answers) {
      noEnglish();
      await fireEvent.press(read(answer));
    }
    const wishes = { vibe: 'Low-key & chill', budgetMinUsd: 20, budgetMaxUsd: 40, groupSize: 2, publicOnly: true, safetyPrefs: { languageRequired: true }, rawAnswers: english };
    expect(api.runMatch.mock.calls).toEqual([['Da Nang', wishes, 10]]);
    expect(api.saveMatchPreferences.mock.calls).toEqual([[wishes]]);

    // Nobody matches: the page repeats the wishes, and one press drops the budget.
    await screen.findByText(tr('buddy.yourPreferences'));
    noEnglish();
    for (const answer of words.answers) expect(read(answer)).toBeTruthy();
    await fireEvent.press(screen.getByText(tr('buddy.relaxBudget')));
    expect(api.runMatch.mock.calls[1]).toEqual(['Da Nang', { ...wishes, budgetMinUsd: undefined, budgetMaxUsd: undefined, rawAnswers: { ...english, budget: 'Flexible' } }, 10]);
    expect(read(words.relaxed)).toBeTruthy();
  });

  it('a language typed in the own language finds the Buddies who speak it, and they are shown in it', async () => {
    const { Marketplace, api, render, screen, fireEvent, tr } = app();
    mockParams.of = { city: 'Da Nang', language: 'Vietnamese' }; // as the Match Quiz hands it over
    api.searchBuddies.mockResolvedValue({ ok: true, data: { buddies: [buddy], total: 1, page: 1, perPage: 10 } } as never);
    await render(<Marketplace />);
    await fireEvent.press(screen.getByText(tr('buddy.moreFilters')));
    const field = screen.getByPlaceholderText(tr('buddy.eGEnglishSpanish'));
    expect(field.props.value).toBe(words.card[3].split(' · ')[0]);
    expect(api.searchBuddies.mock.calls[0]![0]).toMatchObject({ language: 'Vietnamese' });
    await fireEvent.changeText(field, words.typed);
    await fireEvent(field, 'submitEditing');
    expect(api.searchBuddies.mock.calls.at(-1)![0]).toMatchObject({ city: 'Da Nang', language: 'Vietnamese' });
    for (const text of words.card) expect(read(text)).toBeTruthy();
    noEnglish();
  });

  it('asks for a Buddy in the next city: the form speaks the language, the server gets the names it stores', async () => {
    const { Tools, api, render, screen, fireEvent, tr } = app();
    mockParams.of = { mode: 'introductions', booking: 'bk-1' };
    const scope = { market: 'Hanoi', service: 'food', kind: 'referral', active: false };
    api.rabProduct.mockImplementation((async (path: string) => ({ ok: true, data: { data: path.startsWith('referral-request?') ? { isTraveler: true, scope } : [] } })) as never);
    await render(<Tools />);
    expect((await screen.findByLabelText(tr('buddyHost.serviceNeeded'))).props.value).toBe(words.kind);
    await fireEvent.changeText(screen.getByLabelText(tr('buddyHost.destinationCity')), words.city);
    noEnglish();
    await fireEvent.press(screen.getByText(tr('buddyHost.askMyBuddyRecommendation')));
    expect(api.rabProduct.mock.calls.filter(([, sent]) => sent)).toEqual([['referral-request', { ...scope, booking: 'bk-1', market: 'Da Nang', active: true }]]);
  });
});
