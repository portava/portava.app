/**
 * A read that gets no answer: a screen that already showed something keeps it, says that it may be old and offers a
 * retry; a screen that showed nothing says that the read failed, and never that there is nothing.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const mockParams: Record<string, string> = { requestId: 'req-1', id: 'bk-1', bookingId: 'bk-1', city: 'Cebu' };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: the city is a precondition of the marketplace, not under test.
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({
  GlobalPlacePicker: ({ onSelect }: { onSelect: (place: unknown) => void }) => {
    require('react').useEffect(() => { onSelect({ city: 'Cebu', name: 'Cebu', lat: 1, lng: 1 }); }, []);
    return null;
  },
}));
// NOTE: intentional stub — the search only falls back to these coordinates.
jest.mock('../../../src/context/LocationContext', () => ({ useLocationContext: () => ({ resolvedLocation: { place: { city: 'Tokyo' }, coords: { lat: 35.7, lng: 139.7 } } }) }));
// NOTE: intentional stub — the card's own reads are not under test.
jest.mock('../../../src/components/cards/ProfileCard', () => ({
  ProfileCard: ({ displayName }: { displayName: string }) => require('react').createElement(require('react-native').Text, null, displayName),
}));
jest.mock('../../../src/hooks/compass/useCompassFeedback', () => ({
  ...jest.requireActual('../../../src/hooks/compass/useCompassFeedback'), useCompassFeedback: () => ({ sendFeedback: async () => true }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getRequest: jest.fn(), getRequestOffers: jest.fn(), getMyOffers: jest.fn(), getMatchingRequests: jest.fn(), listMyBuddySessions: jest.fn(),
  getDashboardRequests: jest.fn(), getDashboardEarnings: jest.fn(), listMyBuddyBookings: jest.fn(), getEarningsSummary: jest.fn(), getEarningsLedger: jest.fn(),
  getMySavedBuddies: jest.fn(), getBuddyDashboard: jest.fn(), getProfileChecklist: jest.fn(), getDashboardAvailability: jest.fn(), saveDashboardAvailability: jest.fn(),
  searchBuddies: jest.fn(), getAvailableNow: jest.fn(), getLaunchStatus: jest.fn(), getMyBuddyProfile: jest.fn(), getMyApplication: jest.fn(),
  saveBuddy: jest.fn(), unsaveBuddy: jest.fn(), getBuddyProfile: jest.fn(), saveMatchPreferences: jest.fn(), setAvailabilitySettings: jest.fn(),
  getAvailabilitySettings: jest.fn(), getTrainingChecklist: jest.fn(),
}));

import * as service from '../../../src/services/rentABuddy';
import Offers from '../offers';
import Saved from '../saved';
import MyOffers from '../buddy-dashboard/my-offers';
import RequestsInbox from '../buddy-dashboard/requests-inbox';
import Requests from '../buddy-dashboard/requests';
import Sessions from '../buddy-dashboard/sessions';
import Earnings from '../buddy-dashboard/earnings';
import Ledger from '../buddy-dashboard/earnings-ledger';
import Dashboard from '../buddy-dashboard/index';
import Availability from '../buddy-dashboard/availability';
import Calendar from '../buddy-dashboard/availability-calendar';
import Apply from '../become/apply';
import Landing from '../index';
import Marketplace from '../marketplace';
import Search from '../search';
import BuddyPage from '../buddy/[id]';
import MatchQuiz from '../match-quiz';
import { router } from 'expo-router';

const on = (name: string) => (service as unknown as Record<string, jest.Mock>)[name]!;
const ok = (data: unknown) => ({ ok: true, data });
/** What the shared request answers when nothing came within its limit. */
const lost = { ok: false, error: 'network_error', transportFailed: true };
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const refresh = async () => {
  let pull: (() => void) | undefined;
  const walk = (node: any) => { if (!node?.props) return; pull ??= node.props.refreshControl?.props.onRefresh; (node.children ?? []).forEach(walk); };
  walk(screen.container);
  if (!pull) throw new Error('nothing to pull down');
  await act(async () => { pull!(); });
  await settle();
};

const booking = (over: object = {}) => ({
  id: 'bk-1', buddyId: 'bp', travelerId: 't', packageId: null, tripId: null, bookingDate: '2099-03-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Lisbon',
  category: 'city_tour', notes: 'note Lisbon', totalUsd: 60, status: 'pending', cancelledAt: null, confirmedAt: null, completedAt: null, createdAt: '2099-01-01T00:00:00Z',
  updatedAt: '2099-01-01T00:00:00Z', routePlan: [], telegraphThreadId: null, ...over,
});
const offer = {
  id: 'a', requestId: 'req-1', buddyProfileId: 'bp', buddyUserId: 'bu', proposedPriceUsd: 40, depositAmountUsd: 0, cashBalanceUsd: 0, proposedStart: null, proposedEnd: null,
  meetupLocation: 'Rossio', message: null, includedServices: [], addonsOffered: [], paymentMode: 'full_in_app', expiresAt: '2099-01-01T00:00:00Z', status: 'pending',
  acceptedBookingId: null, createdAt: '2026-01-01T00:00:00Z',
};
const request = {
  id: 'req-1', travelerId: 't', city: 'Porto', lat: null, lng: null, category: 'food', desiredDate: null, desiredTime: null, durationMinutes: 60, groupSize: 1, budgetMinUsd: null,
  budgetMaxUsd: null, languageNeeded: null, energyType: null, paymentModePref: null, notes: null, status: 'open', expiresAt: '2099-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z',
};
const buddy = {
  id: 'ana', userId: 'user-ana', displayName: 'Ana', city: 'Cebu', country: 'PH', categories: ['city'], languages: ['English'], verified: true, verifiedAt: null, averageRating: 5,
  reviewCount: 1, hourlyRateUsd: 1, status: 'active', galleryUrls: [],
};
const summary = {
  isEstimated: true, warning: 'w', today: { bookingCount: 0, bookings: [] }, upcoming: { bookingCount: 0, bookings: [] },
  completed: { count: 1, totalUsd: 40, depositScheduled: 44, depositCollected: 36, cashBalanceDue: 0, cashBalanceConfirmed: 0, inAppAmountCollected: 36 },
  awaitingPayoutUsd: 36, tips: { total: 0, count: 0 }, estimatedPlatformFeeUsd: 4, estimatedBuddyEarningsUsd: 36, statusBreakdown: { completed: 1, disputed: 0, cancelled: 0 },
  trustScore: null, trustLevel: null, profileViews: 0, searchAppearances: 0, repeatClientCount: 0, cityRanking: null, averageRating: null, reviewCount: 0,
};
const entry = {
  id: 'e1', bookingId: 'b1', pricingType: 'booking one', totalBookingUsd: 40, depositAmount: 0, cashBalanceDue: 0, tipUsd: 0, platformFeePercent: 10, platformFeeAmount: 4,
  buddyNetEstimatedAmount: 36, inAppAmountCollected: 36, cashBalanceConfirmed: false, isEstimated: false, warning: 'w', createdAt: '2026-08-01T00:00:00Z',
};
const dashboard = { profile: { id: 'bp', status: 'active', displayName: 'Lab Buddy', categories: [] }, upcomingBookings: 0, pendingRequests: 0, totalEarningsUsd: 0, averageRating: null, reviewCount: 0 };

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  for (const f of Object.values(service)) if (jest.isMockFunction(f)) (f as unknown as jest.Mock).mockReset().mockResolvedValue(lost);
  on('getRequest').mockResolvedValue(ok({ request }));
  (router.replace as jest.Mock).mockClear();
});
afterEach(() => { jest.restoreAllMocks(); });

const lists: Array<{ name: string; Screen: React.ComponentType; reads: Record<string, unknown>; shows: string | RegExp; empty?: RegExp }> = [
  { name: 'offers for a request', Screen: Offers, reads: { getRequestOffers: { offers: [offer] } }, shows: 'Rossio', empty: /No offers/i },
  { name: 'my offers', Screen: MyOffers, reads: { getMyOffers: { offers: [offer] } }, shows: /Rossio/, empty: /No offers/i },
  { name: 'open requests', Screen: RequestsInbox, reads: { getMatchingRequests: { requests: [request] } }, shows: 'Porto', empty: /No (matching|open) requests/i },
  { name: 'booking requests', Screen: Requests, reads: { getDashboardRequests: { requests: [booking()] } }, shows: /note Lisbon/, empty: /No (pending )?requests/i },
  { name: 'my sessions', Screen: Sessions, reads: { listMyBuddySessions: [booking({ status: 'scheduled' })] }, shows: /Lisbon/, empty: /No sessions/i },
  { name: 'saved Buddies', Screen: Saved, reads: { getMySavedBuddies: { saved: [buddy] } }, shows: 'Ana', empty: /No saved/i },
  { name: 'the ledger', Screen: Ledger, reads: { getEarningsSummary: summary, getEarningsLedger: { ledger: [entry], total: 1 } }, shows: 'booking one', empty: /No earnings|No entries/i },
  { name: 'earnings', Screen: Earnings, reads: { getDashboardEarnings: { totalUsd: 777, thisMonthUsd: 0, completedBookings: 1, breakdown: [] }, listMyBuddyBookings: { bookings: [] } }, shows: /777/ },
  { name: 'the dashboard', Screen: Dashboard, reads: { getBuddyDashboard: dashboard, getDashboardRequests: { requests: [] }, getProfileChecklist: { checklist: [], allComplete: true }, getDashboardAvailability: { settings: { availableNow: false } }, listMyBuddySessions: [] }, shows: /Lab Buddy/ },
];

describe.each(lists)('$name', ({ Screen, reads, shows, empty }) => {
  const answer = () => { for (const [f, data] of Object.entries(reads)) on(f).mockResolvedValue(ok(data)); };
  const nothing = () => { for (const f of Object.keys(reads)) on(f).mockResolvedValue(lost); };

  it('keeps what was read, says that it may be old, and reads again on request', async () => {
    answer();
    await render(<Screen />); await settle();
    expect(screen.getAllByText(shows).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('stale-note')).toBeNull();
    nothing();
    await refresh();
    expect(screen.getAllByText(shows).length).toBeGreaterThan(0);
    expect(screen.getByTestId('stale-note')).toBeTruthy();
    answer();
    await fireEvent.press(screen.getByText('Try again')); await settle();
    expect(screen.getAllByText(shows).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('stale-note')).toBeNull();
  });

  it('shows a failure with a retry when nothing was read yet', async () => {
    nothing();
    await render(<Screen />); await settle();
    expect(screen.queryAllByText(shows)).toHaveLength(0);
    if (empty) expect(screen.queryByText(empty)).toBeNull();
    expect(screen.queryByText(/network_error/)).toBeNull();
    answer();
    await fireEvent.press(screen.getAllByText(/^(Try again|Retry)$/i)[0]!); await settle();
    expect(screen.getAllByText(shows).length).toBeGreaterThan(0);
  });

  it('a refusal is not hidden behind the old rows', async () => {
    answer();
    await render(<Screen />); await settle();
    for (const f of Object.keys(reads)) on(f).mockResolvedValue({ ok: false, error: 'forbidden', httpStatus: 403 });
    await refresh();
    expect(screen.queryAllByText(shows)).toHaveLength(0);
  });
});

it('the dashboard says which part could not be read, and does not load for ever', async () => {
  on('getBuddyDashboard').mockResolvedValue(ok(dashboard));
  await render(<Dashboard />); await settle();
  expect(screen.queryByText('Loading checklist…')).toBeNull();
  expect(screen.getByText("Couldn't load your bookings")).toBeTruthy(); expect(screen.getByText("Couldn't load your requests")).toBeTruthy();
  on('listMyBuddySessions').mockResolvedValue(ok([]));
  on('getProfileChecklist').mockResolvedValue(ok({ checklist: [], allComplete: true }));
  on('getDashboardRequests').mockResolvedValue(ok({ requests: [] }));
  await fireEvent.press(screen.getByText('The checklist could not be loaded. Try again')); await settle();
  expect(screen.queryByText("Couldn't load your bookings")).toBeNull();
  expect(screen.queryByText("Couldn't load your requests")).toBeNull();
  expect(screen.queryByText(/checklist could not be loaded/)).toBeNull();
});

it('the dashboard keeps requests and accepted bookings apart, the running one first', async () => {
  on('getBuddyDashboard').mockResolvedValue(ok(dashboard)); on('getProfileChecklist').mockResolvedValue(ok({ checklist: [], allComplete: true }));
  on('getDashboardRequests').mockResolvedValue(ok({ requests: [booking({ id: 'r1', status: 'requested', notes: 'asks for a day' })] }));
  on('listMyBuddySessions').mockResolvedValue(ok([
    booking({ id: 's0', status: 'scheduled', notes: 'never began', bookingDate: '2020-01-05' }),
    booking({ id: 's1', status: 'scheduled', notes: 'next week', bookingDate: '2099-01-05' }), booking({ id: 's2', status: 'in_progress', notes: 'right now' }),
    booking({ id: 's3', status: 'completed_pending_traveler_confirmation', notes: 'already over' }),
  ]));
  await render(<Dashboard />); await settle();
  const words = screen.getAllByText(/^(Booking requests|Upcoming bookings|asks for a day|right now|next week|already over|never began)$/).map((n) => n.props.children);
  // The number tile and the "Manage" row carry the same names as the two sections.
  expect(words.filter((w) => !/^[A-Z]/.test(w))).toEqual(['asks for a day', 'right now', 'next week']);
  expect(words.indexOf('asks for a day')).toBeLessThan(words.lastIndexOf('Upcoming bookings'));
  expect(words.lastIndexOf('Upcoming bookings')).toBeLessThan(words.indexOf('right now'));
});

it('a schedule that was not read cannot be saved as "never available"', async () => {
  await render(<Availability />); await settle();
  expect(screen.getByText("Couldn't load your availability")).toBeTruthy();
  expect(screen.queryByText(/^Save/)).toBeNull();
  on('getDashboardAvailability').mockResolvedValue(ok({ availability: [], settings: { availableNow: false } }));
  await fireEvent.press(screen.getByText(/^(Try again|Retry)$/i)); await settle();
  expect(screen.queryByText("Couldn't load your availability")).toBeNull();
  expect(screen.getAllByText(/^Save/).length).toBeGreaterThan(0);
});

it('the availability calendar can be read again', async () => {
  await render(<Calendar />); await settle();
  const reads = on('getMyBuddyProfile').mock.calls.length;
  await fireEvent.press(screen.getByText(/^(Try again|Retry)$/i)); await settle();
  expect(on('getMyBuddyProfile').mock.calls.length).toBeGreaterThan(reads);
});

it('an application that could not be read does not open as an empty form', async () => {
  await render(<Apply />); await settle();
  expect(screen.getByText("Couldn't load your application")).toBeTruthy();
  const reads = on('getMyApplication').mock.calls.length;
  await fireEvent.press(screen.getByText(/^(Try again|Retry)$/i)); await settle();
  expect(on('getMyApplication').mock.calls.length).toBeGreaterThan(reads);
});

describe('browsing', () => {
  const found = ok({ buddies: [buddy], total: 1, page: 1, perPage: 20 });
  const later = () => act(async () => { await new Promise((r) => setTimeout(r, 900)); });

  it('the start page says that the Buddies could not be loaded, never that there are none', async () => {
    await render(<Landing />); await later();
    expect(screen.getByText('Buddies in Cebu could not be loaded.')).toBeTruthy();
    expect(screen.queryByText(/^No(body| Buddies)\b/i)).toBeNull();
    on('searchBuddies').mockResolvedValue(found);
    await fireEvent.press(screen.getByText('Try again')); await settle();
    expect(screen.getByText('Ana')).toBeTruthy();
  });

  it.each([['marketplace', Marketplace], ['search', Search]] as const)('the %s keeps the Buddies of the same search', async (_, Screen) => {
    on('searchBuddies').mockResolvedValue(found);
    mockParams.mode = 'results';
    await render(<Screen />); await later();
    expect(screen.getByText('Ana')).toBeTruthy();
    on('searchBuddies').mockResolvedValue(lost);
    await refresh();
    expect(screen.getByText('Ana')).toBeTruthy();
    expect(screen.getByTestId('stale-note')).toBeTruthy();
  });

  it('a Buddy who may have been saved is read again, and the button shows what is saved', async () => {
    on('getBuddyProfile').mockResolvedValueOnce(ok({ buddy, packages: [], addons: [], availability: [], reviews: [], savedByMe: false }))
      .mockResolvedValue(ok({ buddy, packages: [], addons: [], availability: [], reviews: [], savedByMe: true }));
    on('saveBuddy').mockResolvedValue({ ok: false, error: 'no_answer', transportFailed: true });
    await render(<BuddyPage />); await settle();
    await fireEvent.press(screen.getByLabelText('Save Buddy')); await settle();
    expect(screen.getByLabelText('Remove saved Buddy')).toBeTruthy();
    expect(on('saveBuddy')).toHaveBeenCalledTimes(1);
  });

  it('answers of the quiz that may not have been saved are said, and the quiz does not go on', async () => {
    on('saveMatchPreferences').mockResolvedValue({ ok: false, error: 'no_answer', transportFailed: true });
    await render(<MatchQuiz />); await settle();
    for (let i = 0; i < 12 && !on('saveMatchPreferences').mock.calls.length; i += 1) {
      const options = (node: any): any[] => (!node?.props ? [] : [...(node.props.onClick ? [node] : []), ...(node.children ?? []).flatMap(options)]);
      await fireEvent.press(options(screen.container)[2]);
      await fireEvent.press(screen.getAllByText(/^(Next|Continue|Find|See|Show|Match).*/).at(-1)!); await settle();
    }
    expect(on('saveMatchPreferences')).toHaveBeenCalledTimes(1);
    expect((Alert.alert as unknown as jest.Mock).mock.calls.at(-1)!.slice(0, 2).join(': ')).toMatch(/^No reply yet/);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('the answers of the quiz go to the list, and the list searches with them', async () => {
    on('saveMatchPreferences').mockResolvedValue(ok({}));
    await render(<MatchQuiz />); await settle();
    for (const answer of ['Language help', 'Flexible', 'Balanced', 'Spanish', '$20 to $40/hr', 'Full day', 'Verified Buddies only']) {
      await fireEvent.press(screen.getByText(answer));
      await fireEvent.press(screen.getAllByText(/^(Next|Continue|Find|See|Show|Match).*/).at(-1)!); await settle();
    }
    const { params } = (router.replace as jest.Mock).mock.calls.at(-1)![0];
    expect(params).toEqual({ fromQuiz: '1', category: 'language', language: 'Spanish', budget: '40', verified: '1' });
    on('searchBuddies').mockReset().mockResolvedValue(found);
    Object.assign(mockParams, params);
    try {
      await render(<Marketplace />); await later();
      expect(on('searchBuddies').mock.calls[0]![0]).toMatchObject({ category: 'language', language: 'Spanish', maxBudgetUsd: 40, verifiedOnly: true, sortBy: 'best_match' });
    } finally { for (const key of Object.keys(params)) delete (mockParams as Record<string, unknown>)[key]; }
  });
});

it('the "available now" switch of the dashboard shows what the server holds after a change without an answer', async () => {
  on('getBuddyDashboard').mockResolvedValue(ok(dashboard)); on('getDashboardRequests').mockResolvedValue(ok({ requests: [] })); on('getProfileChecklist').mockResolvedValue(ok({ checklist: [], allComplete: true }));
  on('getDashboardAvailability').mockResolvedValueOnce(ok({ settings: { availableNow: false } })).mockResolvedValue(ok({ settings: { availableNow: true } }));
  on('setAvailabilitySettings').mockResolvedValue({ ok: false, error: 'no_answer', transportFailed: true });
  await render(<Dashboard />); await settle();
  const availableNow = () => screen.getAllByRole('switch')[0]!;
  await fireEvent(availableNow(), 'valueChange', true); await settle();
  expect(availableNow().props.value).toBe(true);
  expect((Alert.alert as unknown as jest.Mock).mock.calls.at(-1)![1]).toMatch(/read again and shows what is saved now/);
});
