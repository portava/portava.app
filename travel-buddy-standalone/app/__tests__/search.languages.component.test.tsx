/**
 * The search screen in Vietnamese and Arabic. The server understands English search words, so a ready-made search shows
 * its label everywhere a person reads it, and sends, keeps and links the same words as in English.
 */
import React from 'react';
import { inLanguage } from '../../src/i18n/testing/inLanguage.ts';

// NOTE: intentionally exhaustive — the shared stub has no setParams, which the screen calls with every search.
jest.mock('expo-router', () => {
  const React = require('react');
  const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismiss: jest.fn(), setParams: jest.fn() };
  return {
    router, useRouter: () => router, useLocalSearchParams: () => ({}), usePathname: () => '/search', useSegments: () => ['search'],
    useFocusEffect: (run: () => void | (() => void)) => { React.useEffect(run, []); },
    useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn(), addListener: jest.fn(() => jest.fn()) }),
    Link: ({ children }: { children: React.ReactNode }) => children, Redirect: () => null, Stack: { Screen: () => null }, Tabs: { Screen: () => null },
  };
});
// NOTE: intentionally exhaustive — the real hook asks the phone for its position.
jest.mock('../../src/hooks/useActiveLocation', () => ({
  useActiveLocation: () => ({ locationState: { permissionStatus: 'undetermined', ok: false, coords: null, place: null }, requestLocation: jest.fn() }),
}));
// NOTE: intentionally exhaustive — the session needs the auth client.
jest.mock('../../src/context/SessionContext', () => ({ useSession: () => ({ isAuthed: true, userId: 'user-1' }) }));
// NOTE: intentionally exhaustive — these reach the server; they are what the test looks at.
jest.mock('../../src/services/discovery', () => ({
  searchUnified: jest.fn(), getSearchHistory: jest.fn(), saveSearchHistory: jest.fn(), clearSearchHistory: jest.fn(),
}));
jest.mock('../../src/services/collections.ts', () => ({ saveItem: jest.fn(), unsaveItem: jest.fn(), checkSaved: jest.fn() }));
// NOTE: intentionally exhaustive — the screen is drawn from fixed data, so nothing may load, open or be sent.
jest.mock('../../src/services/compass', () => ({ fetchCompassRecommendations: jest.fn(async () => ({ ok: true, data: { recommendations: [] } })) }));
// NOTE: as above
jest.mock('../../src/hooks/useSearchSuggestions', () => ({ useSearchSuggestions: () => ({ groups: [], loading: false, refused: false }) }));
// NOTE: as above
jest.mock('../../src/platform/input-assistance/services/inputAssistance', () => ({ requestSuggestions: jest.fn(async () => ({ ok: true, suggestions: [], requestId: null })) }));
// NOTE: as above
jest.mock('../../src/platform/input-assistance/services/selectionRecorder', () => ({ recordSuggestionSelection: jest.fn() }));
// NOTE: intentionally exhaustive — a row of people with a request of its own, and it belongs to another part of the app.
jest.mock('../../src/components/compass/CompassTravelerRow', () => ({ CompassTravelerRow: () => null }));
jest.mock('../../src/features/roam/RoamMediaMatches', () => ({ RoamMediaMatches: () => null }));
// NOTE: intentionally exhaustive — keyboard and bar need native modules.
jest.mock('../../src/components/ui/KeyboardSafeView', () => {
  const React = require('react'); const { View } = require('react-native');
  return { KeyboardSafeScrollView: ({ children }: { children: React.ReactNode }) => React.createElement(View, null, children) };
});
// NOTE: as above
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => () => undefined, NavBarFiller: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const row = (over: Record<string, unknown>) => ({
  subtitle: null, avatarUrl: null, imageUrl: null, fallbackInitials: null, locationPreview: null, matchedReason: null, actionState: null,
  privacyState: null, accessState: { canAccess: true }, metadata: null, createdAt: null, startsAt: null, ...over,
});
const FOUND = [
  row({ id: 'country:vietnam', type: 'countries', title: 'Vietnam', destinationRoute: '/country/vietnam' }),
  row({ id: 'city:hoi an', type: 'cities', title: 'Hội An', subtitle: 'Quảng Nam, Vietnam', locationPreview: 'Hội An, Vietnam', destinationRoute: '/city/hoi-an' }),
  row({ id: 'gem-1', type: 'hidden_gems', title: 'Bãi Rạng', destinationRoute: '/hidden-gem/gem-1' }),
  row({ id: 'user-2', type: 'travelers', title: 'Linh Trần', subtitle: '@linh', destinationRoute: '/passport/linh' }),
];
const HISTORY = [
  { id: 'h1', query: 'beach events', search_type: 'events', searched_at: '2026-10-01T10:00:00Z' },
  { id: 'h2', query: 'Cầu Rồng', search_type: 'all', searched_at: '2026-09-30T10:00:00Z' },
];
const WORDS = {
  en: { beach: 'beach events', hiking: 'hiking spots', onRows: ['Country', 'City', 'Vietnam', 'Quảng Nam, Vietnam', 'Hidden Gem', 'Traveler'], save: 'Save Bãi Rạng' },
  vi: { beach: 'sự kiện ở bãi biển', hiking: 'điểm leo núi', onRows: ['Quốc gia', 'Thành phố', 'Việt Nam', 'Quảng Nam, Việt Nam', 'Viên ngọc ẩn', 'Du khách'], save: 'Lưu Bãi Rạng' },
  ar: { beach: 'فعاليات على الشاطئ', hiking: 'أماكن للمشي في الطبيعة', onRows: ['بلد', 'مدينة', 'فيتنام', 'Quảng Nam, فيتنام', 'جوهرة خفية', 'مسافر'], save: 'حفظ \u2068Bãi Rạng\u2069' },
} as const;
const SOON = { timeout: 4000 };
jest.setTimeout(60_000); // the first drawing loads every part of the screen

// English runs through the same lines: what leaves the phone has to be the same three times.
describe.each(['en', 'vi', 'ar'] as const)('search in %s', (locale) => {
  const words = WORDS[locale];
  const app = inLanguage(locale, () => {
    const { INPUT_CONTEXTS } = require('../../src/platform/input-assistance/types/inputContext.ts') as typeof import('../../src/platform/input-assistance/types/inputContext.ts');
    (require('../../src/platform/input-assistance/services/policyStore.ts') as typeof import('../../src/platform/input-assistance/services/policyStore.ts'))._seedPolicyForTests(INPUT_CONTEXTS);
    return {
      SearchScreen: (require('../search.tsx') as typeof import('../search.tsx')).default,
      server: require('../../src/services/discovery') as { searchUnified: jest.Mock; getSearchHistory: jest.Mock; saveSearchHistory: jest.Mock },
      router: (require('expo-router') as { router: { setParams: jest.Mock } }).router,
    };
  });
  const field = () => app().screen.getByDisplayValue(/./);

  beforeEach(() => {
    const { server, router } = app();
    server.getSearchHistory.mockReset().mockResolvedValue(HISTORY);
    server.saveSearchHistory.mockReset().mockResolvedValue('h3');
    server.searchUnified.mockReset().mockResolvedValue({ ok: true, data: { results: FOUND, nextCursor: null, timeLabel: null } });
    router.setParams.mockReset();
  });

  it('a chip shows its label and searches, keeps and links its English words', async () => {
    const { SearchScreen, server, router, render, screen, fireEvent, waitFor, englishOnScreen } = app();
    await render(<SearchScreen />);
    // A search made earlier is shown by its label, words of their own stay as they are.
    expect((await screen.findAllByText(words.beach)).length).toBe(2);
    expect(screen.getByText('Cầu Rồng')).toBeTruthy();
    if (locale !== 'en') expect(englishOnScreen('discovery')).toEqual([]);

    await fireEvent.press(screen.getByText(words.hiking));
    expect(field().props.value).toBe(words.hiking);
    await waitFor(() => expect(server.saveSearchHistory).toHaveBeenCalledTimes(1), SOON);
    expect(server.searchUnified.mock.calls.map(([q, tab]) => [q, tab])).toEqual([['hiking spots', 'all']]);
    expect(server.saveSearchHistory).toHaveBeenCalledWith('hiking spots', 'all');
    expect(router.setParams).toHaveBeenLastCalledWith({ q: 'hiking spots', type: 'all' });

    for (const text of words.onRows) expect(screen.getAllByText(text).length).toBeGreaterThan(0);
    expect(screen.getByLabelText(words.save)).toBeTruthy();
    if (locale !== 'en') expect(englishOnScreen('discovery')).toEqual([]);
  });

  it('the label typed by hand is the same search, and other words go out as they were typed', async () => {
    const { SearchScreen, server, render, screen, fireEvent, waitFor } = app();
    await render(<SearchScreen />);
    await screen.findByText('Cầu Rồng');
    await fireEvent.changeText(screen.getByDisplayValue(''), words.beach);
    expect(field().props.value).toBe(words.beach);
    await fireEvent(field(), 'submitEditing');
    await waitFor(() => expect(server.searchUnified).toHaveBeenCalledTimes(1), SOON);
    expect(server.searchUnified.mock.calls[0]![0]).toBe('beach events');

    await fireEvent.changeText(field(), 'Bà Nà ');
    expect(field().props.value).toBe('Bà Nà ');
    await fireEvent(field(), 'submitEditing');
    await waitFor(() => expect(server.searchUnified).toHaveBeenCalledTimes(2), SOON);
    expect(server.searchUnified.mock.calls[1]![0]).toBe('Bà Nà');
  });
});
