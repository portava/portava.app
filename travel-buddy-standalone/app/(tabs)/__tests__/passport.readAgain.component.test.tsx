/**
 * The own Passport reads its postcards again when they did not load.
 *
 * "Postcards didn't load" and "Map didn't load" stood in it without a way to read them again, although both parts have
 * a button for that. The button is there now, only then. Two things come with it: while the postcards are asked for
 * the tab says that it is loading, and without a connection the open Passport stays. Asking reads the whole Passport
 * again, and a failed profile used to take the page away: a person who pressed "Try again" would have lost it.
 *
 * The real usePassport, PostcardsTab and MapTab run; their requests are doubles.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, act, cleanup, fireEvent, screen } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import PassportScreen from '../passport.tsx';
import { MINIMAL_OWN_PROFILE } from '../../../src/components/__tests__/testUtils.ts';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — requires native camera permissions modules.
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn().mockResolvedValue({ granted: false }),
  launchImageLibraryAsync:             jest.fn().mockResolvedValue({ canceled: true }),
  MediaTypeOptions:                    { Images: 'Images' },
}));

// NOTE: intentionally exhaustive — drives pointer-events on the compact bar.
jest.mock('../../../src/hooks/useCollapsingHeader', () => ({
  useCollapsingHeader: jest.fn(),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/posts', () => ({
  getPendingPosts: jest.fn().mockResolvedValue({ ok: true, data: [] }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/rentABuddy', () => ({
  getMyBuddyProfile: jest.fn().mockResolvedValue({ ok: false }),
}));
// NOTE: intentionally exhaustive — imports Supabase. The real usePassport runs on top of these answers.
const mockProfile = jest.fn(), mockPostcards = jest.fn();
jest.mock('../../../src/services/profile', () => ({
  getMyProfile: (...a: unknown[]) => mockProfile(...a),
  getMyPassportPostcards: (...a: unknown[]) => mockPostcards(...a),
}));
// NOTE: intentionally exhaustive — imports Supabase.
jest.mock('../../../src/services/passportStamps', () => ({
  ...jest.requireActual('../../../src/services/passportStamps'),
  getMyPassportStamps: jest.fn().mockResolvedValue({ ok: true, data: [], total: 0 }),
  getMyPassportMemories: jest.fn().mockResolvedValue({ ok: true, data: [] }),
  getMyPassportSuggestions: jest.fn().mockResolvedValue({ ok: true, data: [] }),
  getPassportMap: jest.fn(() => new Promise(() => {})),
}));
// NOTE: intentionally exhaustive — the real client is not built under jest; the hook only asks whether there is one.
jest.mock('../../../src/lib/supabase', () => ({ isSupabaseConfigured: true, supabase: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) } } }));
// NOTE: intentionally exhaustive — imports Supabase; requireActual OOMs.
jest.mock('../../../src/services/trips', () => ({
  listMyTrips: jest.fn().mockResolvedValue([]),
}));

// NOTE: intentionally exhaustive — accesses native scroll metrics.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => jest.fn(),
  NavBarFiller:           () => null,
}));
// NOTE: intentionally exhaustive — references network services.
jest.mock('../../../src/hooks/usePostcardActions', () => ({
  usePostcardActions: () => ({ busy: null }),
}));
// NOTE: intentionally exhaustive — accesses native Share API.
jest.mock('../../../src/hooks/usePassportShare', () => ({
  usePassportShare: () => ({
    cardRef: { current: null },
    share:   jest.fn(),
    sharing: false,
  }),
}));
// NOTE: intentionally exhaustive — calls Supabase realtime subscriptions.
const mockRingState = jest.fn();
jest.mock('../../../src/hooks/useHighlightRingState', () => ({
  useHighlightRingState:    (...a: unknown[]) => mockRingState(...a),
  invalidateHighlightCache: jest.fn(),
}));
// NOTE: intentionally exhaustive — calls backend timing APIs.
jest.mock('../../../src/hooks/useScreenTiming', () => ({
  useScreenTiming: () => ({ markFirstContent: jest.fn(), epoch: 0 }),
}));

// NOTE: intentionally exhaustive — imports Supabase + native-incompatible modules.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: 'user-test-1', isAuthed: true, signOut: jest.fn() }),
}));

const mockRefreshAvailability = jest.fn().mockResolvedValue(undefined);

// NOTE: intentionally exhaustive — initialises Zustand at module level.
jest.mock('../../../src/context/AvailabilityStore', () => ({
  useAvailabilityStore: () => ({
    availability: { openToMeet: false, trips: [] },
    quickStatus:  null,
    refresh:      (...args: unknown[]) => mockRefreshAvailability(...args),
  }),
}));

// NOTE: intentionally exhaustive — re-exports from context files pulling Zustand.
jest.mock('../../../src/lib/availabilityChip', () => ({
  resolveAvailabilityChip: () => null,
}));

// NOTE: intentionally exhaustive — transitively imports RN components.
let mockSections = ['identity', 'tabs'];
jest.mock('../../../src/components/passport/passportSections', () => ({
  resolveSectionOrder:   () => mockSections,
  resolveHiddenSections: () => new Set(),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/passportTabs', () => ({
  ...jest.requireActual('../../../src/components/passport/passportTabs'),
  resolveTabOrder: () => ['postcards', 'map', 'plans', 'stamps', 'memories', 'destinations'],
  TAB_LABELS: { postcards: 'Postcards', map: 'Map', plans: 'Plans', stamps: 'Stamps', memories: 'Memories', destinations: 'Destinations' },
}));

// NOTE: intentionally exhaustive — uses native Date operations.
jest.mock('../../../src/utils/destinationGrouping', () => ({
  groupByDestination: () => mockPlaces,
}));
let mockPlaces: object[] = [];

const Null = () => null;

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/NotificationBell', () => ({ NotificationBell: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/HighlightViewer', () => ({ HighlightViewer: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/HighlightComposer', () => ({ HighlightComposer: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PostcardComposer', () => ({ PostcardComposer: Null }));
// NOTE: intentional stub — not under test here.
const mockPart = (name: string) => (p: Record<string, unknown>) => { mockParts[name] = p; return null; };
const mockParts: Record<string, Record<string, unknown>> = {};
jest.mock('../../../src/components/MemoriesTab', () => ({ MemoriesTab: (p: Record<string, unknown>) => mockPart('memories')(p) }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/TripsTab', () => ({ TripsTab: Null }));
// NOTE: intentional stub — records when the page asks for this sheet.
const mockSuggested = jest.fn();
jest.mock('../../../src/components/SuggestedMemoryModal', () => ({ SuggestedMemoryModal: (p: { visible: boolean }) => { mockSuggested(p.visible); return null; } }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ProfileCompletionCard', () => ({ ProfileCompletionCard: Null }));
// NOTE: intentional stub — what the page hands to the picture that is shared is recorded.
const mockShareCard = jest.fn();
jest.mock('../../../src/components/PassportShareCard', () => ({ PassportShareCard: (p: Record<string, unknown>) => { mockShareCard(p); return null; } }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/StampsTab', () => ({ StampsTab: (p: Record<string, unknown>) => mockPart('stamps')(p) }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/create/CreateHubSheet', () => ({ CreateHubSheet: Null }));
// NOTE: intentional stub — not under test here; real card pulls SVG + native image.
jest.mock('../../../src/components/passport/PassportIdentityCard', () => ({ PassportIdentityCard: Null, PassportStatsRow: Null }));
// NOTE: intentional stub — records what the page gives the owner's menu.
const mockMenu = jest.fn();
jest.mock('../../../src/components/passport/PassportOwnerMenuSheet', () => ({ PassportOwnerMenuSheet: (p: Record<string, unknown>) => { mockMenu(p); return null; } }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportDivider', () => ({ PassportDivider: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportStampCollection', () => ({ PassportStampCollection: (p: Record<string, unknown>) => mockPart('collection')(p) }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportStampsFullView', () => ({ PassportStampsFullView: Null }));
// NOTE: intentional stub — not under test here.
const mockStripProps = jest.fn();
jest.mock('../../../src/components/passport/PassportHighlightsStrip', () => ({
  PassportHighlightsStrip: (p: Record<string, unknown>) => { mockStripProps(p); return null; },
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportAboutSection', () => ({ PassportAboutSection: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportSectionReorderSheet', () => ({ PassportSectionReorderSheet: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportTabReorderSheet', () => ({ PassportTabReorderSheet: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/TrustScoreInfoSheet', () => ({ TrustScoreInfoSheet: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportTravelInfoSection', () => ({ PassportTravelInfoSection: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/compass/CompassStatusCard', () => ({ CompassStatusCard: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/compass/CompassPassportSuggestions', () => ({ CompassPassportSuggestions: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/DestinationsTab', () => ({ DestinationsTab: () => require('react').createElement(require('react-native').View, { testID: 'destinations' }) }));
// NOTE: intentional stub — not under test here; real AppHeader uses reanimated.
jest.mock('../../../src/components/ui/AppHeader', () => ({ AppHeader: Null }));

const { useCollapsingHeader } = require('../../../src/hooks/useCollapsingHeader.ts');

const OWN = { ...MINIMAL_OWN_PROFILE, id: 'user-test-1' };
const CARD = { id: 'c1', userId: OWN.id, mediaUrl: null, media: [], caption: null, note: null, locationName: null, locationCity: 'Kamakura', locationCountry: 'Japan', createdAt: '2026-12-02T10:00:00Z', postId: 'post-1', pinnedAt: null };
const read = { ok: true, data: [CARD] }, failed = { ok: false, data: null, errorKind: 'db_error' };
const offline = { ok: false, data: null, errorKind: 'network_unreachable', message: 'Network unavailable' };
const later = <T,>() => { let answer!: (value: T) => void; return { wait: new Promise<T>(yes => { answer = yes; }), answer: (value: T) => act(async () => { answer(value); }) }; };
const open = async () => { await render(<PassportScreen />); await act(async () => {}); };
const press = (what: Parameters<typeof fireEvent.press>[0]) => act(async () => { fireEvent.press(what); });
const tab = (name: string) => press(screen.getByRole('tab', { name }));
/** The button of the part itself; the story above has one of its own. */
const again = () => screen.queryByRole('button', { name: 'Try again' });

beforeEach(async () => {
  await AsyncStorage.clear(); // the saved copy of the test before this one
  jest.clearAllMocks();
  mockRefreshAvailability.mockResolvedValue(undefined);
  mockRingState.mockReturnValue({ hasActive: false, allViewed: false, highlights: [], unreadable: false });
  useCollapsingHeader.mockReturnValue({ largeHeaderStyle: {}, compactBarStyle: {}, compactBarInteractive: false });
  mockProfile.mockResolvedValue({ ok: true, data: OWN });
  mockPostcards.mockResolvedValue(failed);
});
afterEach(async () => { await act(async () => {}); cleanup(); });

describe.each([['Postcards', "Postcards didn't load"], ['Map', "Map didn't load"]])('%s', (name, title) => {
  it('reads them again, says so meanwhile, and shows what came', async () => {
    await open();
    await tab(name);
    expect(screen.getByText(title)).toBeTruthy();
    const wait = later<unknown>();
    mockPostcards.mockReturnValue(wait.wait);
    await press(again()!);
    expect(mockPostcards).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('Loading passport section')).toBeTruthy();
    expect(screen.queryByText(title)).toBeNull();
    await wait.answer(read);
    expect(screen.queryByLabelText('Loading passport section')).toBeNull();
    expect(screen.queryByText(title)).toBeNull();
    expect(again()).toBeNull();
  });

  it('says it again, with the button, when that failed too', async () => {
    await open();
    await tab(name);
    await press(again()!);
    expect(screen.getByText(title)).toBeTruthy();
    await press(again()!);
    expect(mockPostcards).toHaveBeenCalledTimes(3);
  });

  it('keeps the open Passport when there is no connection, and reads it when there is one again', async () => {
    await open();
    await tab(name);
    mockProfile.mockResolvedValue(offline);
    mockPostcards.mockResolvedValue(offline);
    await press(again()!);
    expect(screen.queryByText('Could not load your passport')).toBeNull();
    expect(screen.getByText(title)).toBeTruthy();
    mockProfile.mockResolvedValue({ ok: true, data: { ...OWN } });
    mockPostcards.mockResolvedValue(read);
    await press(again()!);
    expect(screen.queryByText(title)).toBeNull();
  });
});

// They have a "Try again" of their own, and it asks for the whole Passport as well.
describe('the stamps and the memories', () => {
  const { getMyPassportStamps, getMyPassportMemories } = jest.requireMock('../../../src/services/passportStamps');
  const notReached = { ok: false, message: 'Network unavailable' };
  beforeEach(() => {
    mockSections = ['identity', 'tabs', 'stamps'];
    mockPostcards.mockResolvedValue(read);
    getMyPassportStamps.mockResolvedValue(notReached);
    getMyPassportMemories.mockResolvedValue(notReached);
  });
  afterEach(() => {
    mockSections = ['identity', 'tabs'];
    getMyPassportStamps.mockResolvedValue({ ok: true, data: [], total: 0 });
    getMyPassportMemories.mockResolvedValue({ ok: true, data: [] });
  });

  it.each([['Stamps', 'stamps', 'onRetry'], ['Memories', 'memories', 'onReload'], ['Postcards', 'collection', 'onRetry']])(
    'in the tab %s (%s): without a connection the open Passport stays', async (name, part, ask) => {
      await open();
      await tab(name);
      mockProfile.mockResolvedValue(offline);
      mockPostcards.mockResolvedValue(offline);
      await act(async () => { (mockParts[part]![ask] as () => void)(); });
      expect(mockProfile).toHaveBeenCalledTimes(2);
      expect(screen.queryByText('Could not load your passport')).toBeNull();
      expect(screen.getByRole('tab', { name })).toBeTruthy();
    });

  it('the memories say that they are being read until they were answered', async () => {
    await open();
    await tab('Memories');
    expect(mockParts.memories!.unreadable).toBe(true);
    const wait = later<unknown>();
    getMyPassportMemories.mockReturnValue(wait.wait);
    await act(async () => { (mockParts.memories!.onReload as () => void)(); });
    expect(screen.getByLabelText('Loading passport section')).toBeTruthy();
    await wait.answer(notReached);
    expect(screen.queryByLabelText('Loading passport section')).toBeNull();
    expect(mockParts.memories!.unreadable).toBe(true);
  });
});

// They are gathered from the postcards, the memories and the trips. "No destinations yet" stood there when these did not load.
describe('the destinations', () => {
  afterEach(() => { mockPlaces = []; });
  const label = () => screen.getByRole('tab', { name: 'Destinations' });

  it('are not called none, and not counted, when a part of them did not load', async () => {
    await open();
    await tab('Destinations');
    expect(screen.queryByTestId('destinations')).toBeNull();
    expect(screen.getByText('Destinations didn’t load')).toBeTruthy();
    expect(screen.getByText('We could not read all of your postcards, memories and trips. Check your connection and try again.')).toBeTruthy();
    const wait = later<unknown>();
    mockPostcards.mockReturnValue(wait.wait);
    await press(again()!);
    expect(screen.getByLabelText('Loading passport section')).toBeTruthy();
    await wait.answer(read);
    expect(screen.queryByTestId('destinations-unread')).toBeNull();
    expect(screen.getByTestId('destinations')).toBeTruthy();
  });

  it('those that are known stay, with the word that some may be missing', async () => {
    mockPlaces = [{}, {}];
    await open();
    await tab('Destinations');
    expect(screen.getByText('Some destinations may be missing')).toBeTruthy();
    expect(screen.getByTestId('destinations')).toBeTruthy();
    expect(label()).toHaveTextContent('Destinations');
    mockPostcards.mockResolvedValue(read);
    await press(again()!);
    expect(label()).toHaveTextContent('Destinations · 2');
  });

  it('trips that did not load are asked for with the same button', async () => {
    const { listMyTrips } = jest.requireMock('../../../src/services/trips');
    mockPostcards.mockResolvedValue(read);
    listMyTrips.mockRejectedValueOnce(new Error('offline'));
    await open();
    await tab('Destinations');
    expect(screen.getByTestId('destinations-unread')).toBeTruthy();
    const before = listMyTrips.mock.calls.length, wait = later<unknown>();
    listMyTrips.mockReturnValueOnce(wait.wait);
    await press(again()!);
    expect(listMyTrips).toHaveBeenCalledTimes(before + 1);
    expect(screen.getByLabelText('Loading passport section')).toBeTruthy(); // not "No destinations yet" meanwhile
    expect(screen.queryByTestId('destinations')).toBeNull();
    await wait.answer([]);
    expect(screen.queryByTestId('destinations-unread')).toBeNull();
  });
});

it('a refusal still takes the page, also after "Try again"', async () => {
  await open();
  mockProfile.mockResolvedValue({ ok: false, data: null, errorKind: 'forbidden', message: 'This account is not available.' });
  await press(again()!);
  expect(screen.getByText('Could not load your passport')).toBeTruthy();
  expect(screen.queryByText("Postcards didn't load")).toBeNull();
});

it('there is nothing to try again when they were read', async () => {
  mockPostcards.mockResolvedValue(read);
  await open();
  for (const name of ['Postcards', 'Map']) {
    await tab(name);
    expect(again()).toBeNull();
  }
});

it('the story above asks for them too, and the open Passport stays there as well', async () => {
  await open();
  mockProfile.mockResolvedValue(offline);
  mockPostcards.mockResolvedValue(offline);
  await press(screen.getByRole('button', { name: 'Try again, load the story' }));
  expect(mockPostcards).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Postcards didn't load")).toBeTruthy();
});

// Coming back to the page and pulling it down read everything again as well. Without a connection that took the page away.
describe('read again without being asked for a part', () => {
  const pull = () => screen.getByTestId('main-scroll').props.refreshControl.props as { refreshing: boolean; onRefresh: () => void };
  const old = 'Could not refresh your passport. What you see may be out of date.';
  const refresh = () => screen.queryByRole('button', { name: 'Try again, refresh your passport' });
  beforeEach(() => { mockPostcards.mockResolvedValue(read); });

  it('pulled down without a connection: the Passport stays, says that it may be old, and is read with the button', async () => {
    await open();
    expect(screen.queryByText(old)).toBeNull();
    mockProfile.mockResolvedValue(offline);
    mockPostcards.mockResolvedValue(offline);
    await act(async () => { pull().onRefresh(); });
    expect(screen.queryByText('Could not load your passport')).toBeNull();
    expect(screen.queryByText("Postcards didn't load")).toBeNull(); // the ones that were read are still there
    expect(screen.getByText(old)).toBeTruthy();
    expect(pull().refreshing).toBe(false); // it waited eight seconds for a success that could not come

    const wait = later<unknown>();
    mockProfile.mockReturnValue(wait.wait);
    mockPostcards.mockResolvedValue(read);
    await press(refresh()!);
    expect(refresh()!.props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    await wait.answer({ ok: true, data: { ...OWN } });
    expect(screen.queryByText(old)).toBeNull();
    expect(refresh()).toBeNull();
  });

  it('stands above the page also when the owner has put another part first', async () => {
    mockSections = ['tabs', 'identity'];
    try {
      await open();
      mockProfile.mockResolvedValue(offline);
      await act(async () => { pull().onRefresh(); });
      expect(screen.getAllByText(old)).toHaveLength(1);
    } finally { mockSections = ['identity', 'tabs']; }
  });

  it('a no takes the page there too', async () => {
    await open();
    mockProfile.mockResolvedValue({ ok: false, data: null, errorKind: 'forbidden', message: 'This account is not available.' });
    await act(async () => { pull().onRefresh(); });
    expect(screen.getByText('Could not load your passport')).toBeTruthy();
    expect(screen.queryByText(old)).toBeNull();
  });
});

it('a first read that fails keeps its page while it is tried again', async () => {
  mockProfile.mockResolvedValue(offline);
  await open();
  const wait = later<unknown>();
  mockProfile.mockReturnValue(wait.wait);
  await press(screen.getByRole('button', { name: 'Retry' }));
  expect(screen.getByText('Could not load your passport')).toBeTruthy();
  expect(screen.queryByText('Sign in to view your passport')).toBeNull(); // it stood there for as long as the answer took
  expect(screen.getByRole('button', { name: 'Retry' }).props.accessibilityState).toMatchObject({ busy: true, disabled: true });
  await wait.answer({ ok: true, data: OWN });
  expect(screen.queryByText('Could not load your passport')).toBeNull();
});
