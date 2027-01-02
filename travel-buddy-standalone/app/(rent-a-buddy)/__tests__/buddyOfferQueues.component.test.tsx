/**
 * The three Buddy offer queues when something changed elsewhere: the traveller's
 * offers on a request, the Buddy's own offers, and the Buddy's open requests.
 * Another device, the deadline or another account can settle a row while it is
 * on screen, so each queue re-reads on return, lets the newest read win, and
 * stops offering an action at the row's own deadline.
 */
import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// Each mounted screen registers here, so a test can push another screen on top and come back.
const mockScreens = new Set<{ blur(): void; focus(): void }>();
let mockSurface = 'viewer-1';
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ requestId: 'req-1' }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    require('react').useEffect(() => {
      let stop = effect();
      const handle = { blur() { stop?.(); stop = undefined; }, focus() { stop = effect(); } };
      mockScreens.add(handle);
      return () => { mockScreens.delete(handle); stop?.(); };
    }, [effect]);
  },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/usePrivateSurfaceKey', () => ({
  ...jest.requireActual('../../../src/hooks/usePrivateSurfaceKey'),
  usePrivateSurfaceKey: () => mockSurface,
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getRequest: jest.fn(), getRequestOffers: jest.fn(), acceptOffer: jest.fn(), declineOffer: jest.fn(),
  getMyOffers: jest.fn(), withdrawOffer: jest.fn(), getMatchingRequests: jest.fn(),
  submitOffer: jest.fn(), getMyBuddyProfile: jest.fn(), getPricingSuggestion: jest.fn(),
}));

import { router } from 'expo-router';
import Offers from '../offers';
import MyOffers from '../buddy-dashboard/my-offers';
import OfferCreate from '../buddy-dashboard/offer-create';
import RequestsInbox from '../buddy-dashboard/requests-inbox';
import * as service from '../../../src/services/rentABuddy';

const api = jest.mocked(service);
const NOW = Date.parse('2030-01-01T12:00:00Z');
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const offer = (id: string, status = 'pending', expiresAt = at(60)) => ({
  id, requestId: 'req-1', buddyProfileId: 'bp', buddyUserId: 'bu', proposedPriceUsd: 40, depositAmountUsd: 0, cashBalanceUsd: 0,
  proposedStart: null, proposedEnd: null, meetupLocation: `Place ${id}`, message: null, includedServices: [], addonsOffered: [],
  paymentMode: 'full_in_app', expiresAt, status, acceptedBookingId: null, createdAt: at(-5),
});
const request = (id = 'req-1', status = 'open', expiresAt = at(120)) => ({
  id, travelerId: 't', city: `City ${id}`, lat: null, lng: null, category: 'food', desiredDate: null, desiredTime: null, durationMinutes: 60,
  groupSize: 1, budgetMinUsd: null, budgetMaxUsd: null, languageNeeded: null, energyType: null, paymentModePref: null, notes: null,
  status, expiresAt, createdAt: at(-5),
});
const ok = (data: unknown) => ({ ok: true, data }) as any;
const no = (error: string) => ({ ok: false, error }) as any;
const checkout = (id: string) => ok({ version: 'v', zone: null, terms: { offer: id, buddy: 'bp', city: 'c', category: 'food', totalMinor: 4000, party: 1, desiredDate: null, desiredTime: null, durationMinutes: 60, startsAt: null, endsAt: null, meetingPlace: null, includedServices: [], addonsOffered: [], message: null, paymentMode: 'full_in_app' } });
function later<T>() { let resolve!: (v: T) => void; return { promise: new Promise<T>((r) => { resolve = r; }), resolve }; }
const settle = () => act(async () => { await jest.advanceTimersByTimeAsync(0); });
const alerts = () => (Alert.alert as jest.Mock).mock.calls.map((c) => String(c[0]));

let appState: Array<(s: string) => void> = [];
beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  jest.clearAllMocks();
  mockScreens.clear(); mockSurface = 'viewer-1'; appState = [];
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, h: (s: string) => void) => {
    appState.push(h); return { remove: () => { appState = appState.filter((x) => x !== h); } };
  }) as any);
  api.getRequest.mockResolvedValue(ok({ request: request() }));
});
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

const leaveAndReturn = () => act(async () => { for (const s of mockScreens) s.blur(); for (const s of mockScreens) s.focus(); await jest.advanceTimersByTimeAsync(0); });
const backgroundAndReturn = () => act(async () => { for (const s of ['background', 'active']) for (const h of [...appState]) h(s); await jest.advanceTimersByTimeAsync(0); });

const queues = [
  { name: 'traveller offers', Screen: Offers, read: api.getRequestOffers, rows: (...ids: string[]) => ok({ offers: ids.map((id) => offer(id)) }), text: (id: string) => `Place ${id}` },
  { name: 'Buddy offers', Screen: MyOffers, read: api.getMyOffers, rows: (...ids: string[]) => ok({ offers: ids.map((id) => offer(id)) }), text: (id: string) => `Time to be agreed · Place ${id}` },
  { name: 'open requests', Screen: RequestsInbox, read: api.getMatchingRequests, rows: (...ids: string[]) => ok({ requests: ids.map((id) => request(id)) }), text: (id: string) => `City ${id}` },
];

describe.each(queues)('$name', ({ Screen, read, rows, text }) => {
  it.each([['another screen', leaveAndReturn], ['the background', backgroundAndReturn]])('re-reads on return from %s', async (_n, comeBack) => {
    read.mockResolvedValueOnce(rows('a', 'b')).mockResolvedValue(rows('a'));
    await render(<Screen />); await settle();
    expect(screen.getByText(text('b'))).toBeTruthy();
    await comeBack();
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(text('b'))).toBeNull();
    expect(screen.getByText(text('a'))).toBeTruthy();
  });

  it('a slow earlier read never replaces a newer one', async () => {
    const slow = later<any>();
    read.mockReturnValueOnce(slow.promise as any).mockResolvedValue(rows('a'));
    await render(<Screen />); await settle();
    await leaveAndReturn();
    await act(async () => { slow.resolve(rows('a', 'b')); await jest.advanceTimersByTimeAsync(0); });
    expect(screen.getByText(text('a'))).toBeTruthy();
    expect(screen.queryByText(text('b'))).toBeNull();
  });

  it('another account never sees the previous rows, even from a late reply', async () => {
    const slow = later<any>();
    read.mockResolvedValueOnce(rows('a')).mockReturnValue(slow.promise as any);
    const view = await render(<Screen />); await settle();
    mockSurface = 'viewer-2';
    await act(async () => { await view.rerender(<Screen />); });
    expect(screen.queryByText(text('a'))).toBeNull();
    await act(async () => { slow.resolve(rows('b')); await jest.advanceTimersByTimeAsync(0); });
    expect(screen.getByText(text('b'))).toBeTruthy();
  });
});

describe('traveller offers', () => {
  const open = async (...offers: ReturnType<typeof offer>[]) => {
    api.getRequestOffers.mockResolvedValue(ok({ offers }));
    await render(<Offers />); await settle();
  };

  it('stops offering Review at the deadline, without a reload', async () => {
    await open(offer('a', 'pending', at(1)), offer('b', 'pending', at(30)));
    expect(screen.getAllByText('Review appointment')).toHaveLength(2);
    expect(screen.getByText('2 pending')).toBeTruthy();
    await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
    expect(screen.getAllByText('Review appointment')).toHaveLength(1);
    expect(screen.getByText('1 pending')).toBeTruthy();
    expect(screen.getByText('Expired')).toBeTruthy();
  });

  it('offers no action on a request that was matched or closed elsewhere', async () => {
    api.getRequest.mockResolvedValue(ok({ request: request('req-1', 'matched') }));
    await open(offer('a'));
    expect(screen.queryByText('Review appointment')).toBeNull();
    expect(screen.getByText(/no longer open/)).toBeTruthy();
  });

  it('a refused Review re-reads the queue', async () => {
    await open(offer('a'));
    api.acceptOffer.mockResolvedValue(no('market_offer_changed'));
    api.getRequestOffers.mockResolvedValue(ok({ offers: [offer('a', 'withdrawn')] }));
    await fireEvent.press(screen.getByText('Review appointment')); await settle();
    expect(screen.getByText('Withdrawn')).toBeTruthy();
    expect(screen.queryByText('Review appointment')).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('a Review answered after leaving never opens checkout, and only one runs at a time', async () => {
    await open(offer('a'), offer('b'));
    const slow = later<any>(); api.acceptOffer.mockReturnValue(slow.promise as any);
    const [a, b] = screen.getAllByText('Review appointment');
    await act(async () => { void fireEvent.press(a!); void fireEvent.press(b!); }); // the same tick, before either button can disable
    expect(api.acceptOffer).toHaveBeenCalledTimes(1);
    await act(async () => { for (const s of mockScreens) s.blur(); slow.resolve(checkout('a')); await jest.advanceTimersByTimeAsync(0); });
    expect(router.push).not.toHaveBeenCalled();
  });

  it('a current Review still opens checkout', async () => {
    await open(offer('a'));
    api.acceptOffer.mockResolvedValue(checkout('a'));
    await fireEvent.press(screen.getByText('Review appointment')); await settle();
    expect(router.push).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ marketOfferId: 'a' }) }));
  });

  it.each([['invalid_transition', 'Offer already settled'], ['Network request failed', 'There was a problem']])('a Decline answered %s re-reads the queue', async (error, title) => {
    await open(offer('a'));
    api.declineOffer.mockResolvedValue(no(error));
    api.getRequestOffers.mockResolvedValue(ok({ offers: [offer('a', 'accepted')] }));
    await fireEvent.press(screen.getByText('Decline')); await settle();
    expect(alerts()).toEqual([title]);
    expect(screen.getByText('Accepted')).toBeTruthy();
    expect(screen.queryByText('Decline')).toBeNull();
  });

  it('offers the server could not check are an error, never "No offers yet"', async () => {
    api.getRequestOffers.mockResolvedValue(ok({ offers: [], unavailable: true }));
    await render(<Offers />); await settle();
    expect(screen.getByText(/^Failed to load offers/)).toBeTruthy();
    expect(screen.queryByText('No offers yet')).toBeNull();
  });
});

describe('Buddy offers', () => {
  const pressWithdraw = async (id: string) => {
    await fireEvent.press(screen.getByTestId(`offer-withdraw-${id}`));
    const buttons = (Alert.alert as jest.Mock).mock.calls.at(-1)![2] as Array<{ text: string; onPress?: () => void }>;
    await act(async () => { buttons.find((b) => b.text === 'Withdraw')!.onPress!(); await jest.advanceTimersByTimeAsync(0); });
  };

  it('shows an offer as expired at its deadline and stops offering Withdraw', async () => {
    api.getMyOffers.mockResolvedValue(ok({ offers: [offer('a', 'pending', at(1))] }));
    await render(<MyOffers />); await settle();
    expect(screen.getByTestId('offer-withdraw-a')).toBeTruthy();
    await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByText('Expired')).toBeTruthy();
    expect(screen.queryByTestId('offer-withdraw-a')).toBeNull();
  });

  it('a lost Withdraw reply re-reads the offer instead of leaving it pending', async () => {
    api.getMyOffers.mockResolvedValueOnce(ok({ offers: [offer('a')] })).mockResolvedValue(ok({ offers: [offer('a', 'withdrawn')] }));
    api.withdrawOffer.mockResolvedValue(no('Network request failed'));
    await render(<MyOffers />); await settle();
    await pressWithdraw('a');
    expect(screen.getByText('Withdrawn')).toBeTruthy();
    expect(screen.queryByTestId('offer-withdraw-a')).toBeNull();
  });
});

it('open requests: a request leaves the queue at its deadline', async () => {
  api.getMatchingRequests.mockResolvedValue(ok({ requests: [request('a', 'open', at(1)), request('b')] }));
  await render(<RequestsInbox />); await settle();
  expect(screen.getByText('2 open in your city')).toBeTruthy();
  await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
  expect(screen.queryByText('City a')).toBeNull();
  expect(screen.getByText('1 open in your city')).toBeTruthy();
});

describe('the offer form when its request closed elsewhere', () => {
  beforeEach(() => {
    api.getMyBuddyProfile.mockResolvedValue(no('not_found'));
    api.getPricingSuggestion.mockResolvedValue(no('not_found'));
  });

  it('is not offered for a request that can no longer be read', async () => {
    api.getRequest.mockResolvedValue(no('not_found'));
    await render(<OfferCreate />); await settle();
    expect(screen.getByText('Request unavailable')).toBeTruthy();
    expect(screen.queryByPlaceholderText('e.g. 80')).toBeNull();
    api.getRequest.mockResolvedValue(ok({ request: request() })); // it was only the connection
    await fireEvent.press(screen.getByText('Try again')); await settle();
    expect(screen.getByPlaceholderText('e.g. 80')).toBeTruthy();
  });

  it('says the request closed and that nothing was sent', async () => {
    api.submitOffer.mockResolvedValue(no('not_found'));
    await render(<OfferCreate />); await settle();
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. 80'), '80');
    await fireEvent.press(screen.getByText(/Send Offer|Submit Offer/i)); await settle();
    expect(alerts()).toEqual(['Request no longer open']);
  });

  it('an outing in a trip gap: times, stops and costs are typed plainly and sent as the server takes them', async () => {
    api.getRequest.mockResolvedValue(ok({ request: { ...request(), category: 'city', gap: { opens_at: '2030-01-02T10:00:00Z', return_by: '2030-01-02T14:00:00Z',
      shared: { startArea: 'Old town', finishArea: 'Main station' } } } }));
    api.submitOffer.mockResolvedValue(ok({}));
    await render(<OfferCreate />); await settle();
    expect(screen.getByText(/City Explorer/)).toBeTruthy();
    expect(screen.queryByText(/with offset|\|/)).toBeNull();
    await fireEvent.changeText(screen.getByLabelText(/Required stops.*stop 1: area/), 'Market hall');
    await fireEvent.changeText(screen.getByLabelText(/Required stops.*stop 1: minutes/), '40');
    await fireEvent.press(screen.getByTestId('add-optional-stop'));
    await fireEvent.press(screen.getByTestId('add-optional-stop')); // stays empty: no stop
    await fireEvent.changeText(screen.getByLabelText(/Optional stops.*stop 1: area/), 'River walk');
    await fireEvent.changeText(screen.getByLabelText(/Optional stops.*stop 1: minutes/), '20');
    await fireEvent.changeText(screen.getByLabelText(/Costs on the way/), '12.50');
    await fireEvent.changeText(screen.getByLabelText('If something falls through'), 'Museum');
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. 80'), '80');
    await fireEvent.press(screen.getByText(/Send Offer|Submit Offer/i)); await settle();
    expect(api.submitOffer.mock.calls[0]![1]).toMatchObject({
      proposedStart: '2030-01-02T10:00:00Z', proposedEnd: '2030-01-02T11:00:00.000Z',
      gapPlan: { finishArea: 'Main station', expensesMinor: 1250, fallback: 'Museum', stops: [
        { area: 'Market hall', minutes: 40, required: true }, { area: 'River walk', minutes: 20, required: false }] },
    });
  });
});

it('names how an offer is paid: whole in the app or whole in cash, also when it was written with a deposit', async () => {
  api.getRequestOffers.mockResolvedValue(ok({ offers: [
    offer('a'), { ...offer('b'), depositAmountUsd: 10, cashBalanceUsd: 30, paymentMode: 'deposit_plus_cash' },
    { ...offer('c'), cashBalanceUsd: 40, paymentMode: 'deposit_plus_cash' }, { ...offer('d'), depositAmountUsd: 40 },
  ] }));
  await render(<Offers />); await settle();
  expect(screen.getAllByText(/in-app|cash/).map((x) => [x.props.children].flat(2).join(''))).toEqual(['Full in-app', '$40.00 cash', '$40.00 cash', 'Full in-app']);
  expect(screen.queryByText(/deposit/i)).toBeNull();
  expect(screen.queryByText(/Expires .*:\d\d:\d\d/)).toBeNull();
});
