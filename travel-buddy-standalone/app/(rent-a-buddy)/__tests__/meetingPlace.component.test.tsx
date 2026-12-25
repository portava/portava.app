/**
 * The place the traveller chose at the checkout is shown to both people: on the
 * booking page, on the session screen, and in the Buddy's requests and sessions.
 * The session screen used to show the city as "Meetup location", and the Buddy
 * saw no place at all.
 */
import React from 'react';
import { act, render, screen, within } from '@testing-library/react-native';
import { useLocalSearchParams } from 'expo-router';
import * as api from '../../../src/services/rentABuddy';
import Active from '../active';
import BookingDetail from '../booking/[id]';
import Requests from '../buddy-dashboard/requests';
import Sessions from '../buddy-dashboard/sessions';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: jest.fn(),
  useFocusEffect: (effect: () => void) => jest.requireActual('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useBottomInset', () => ({
  ...jest.requireActual('../../../src/hooks/useBottomInset'),
  useStickyBarInset: () => ({ inset: 100, onBarLayout: () => {} }), useBottomInset: () => 100, usePlainBottomInset: () => 100,
}));
jest.mock('../../../src/services/safeReturn', () => ({
  ...jest.requireActual('../../../src/services/safeReturn'), getActiveSession: jest.fn().mockResolvedValue({ session: null }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getBooking: jest.fn(), getBuddyBlockedDates: jest.fn(), getDashboardRequests: jest.fn(), listMyBuddySessions: jest.fn(),
}));

const PLACE = 'Museum entrance, by the clock';
const on = (name: keyof typeof api) => api[name] as unknown as jest.Mock;
const ok = (data: unknown) => ({ ok: true, data });
const booking = (over: object = {}) => ({
  id: 'bk-1', buddyId: 'bp', travelerId: 't', packageId: null, tripId: null, bookingDate: '2099-03-01', startTime: null, durationH: 2, groupSize: 1, city: 'Lisbon',
  category: 'city', notes: null, totalUsd: 60, status: 'requested', cancelledAt: null, confirmedAt: null, completedAt: null, createdAt: '2099-01-01T00:00:00Z',
  updatedAt: '2099-01-01T00:00:00Z', routePlan: [], telegraphThreadId: null, viewerIsTraveler: true, meetingPlace: PLACE, ...over,
});
async function show(Screen: React.ComponentType, over: object = {}) {
  on('getBooking').mockResolvedValue(ok({ booking: booking(over) }));
  on('getDashboardRequests').mockResolvedValue(ok({ requests: [booking(over)] }));
  on('listMyBuddySessions').mockResolvedValue(ok([booking(over)]));
  await render(<Screen />);
  await act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });
}
/** The text that stands with a label, in the same block. */
const beside = (label: string) => within(screen.getByText(label).parent!);

beforeEach(() => {
  jest.mocked(useLocalSearchParams).mockReturnValue({ id: 'bk-1', bookingId: 'bk-1' });
  on('getBuddyBlockedDates').mockResolvedValue(ok({ blocked: [] }));
});

describe.each([['traveller', true], ['Buddy', false]])('for the %s', (_who, viewerIsTraveler) => {
  it('the booking page shows the place', async () => {
    await show(BookingDetail, { viewerIsTraveler });
    expect(beside('Meeting place').getByText(PLACE)).toBeTruthy();
    expect(screen.queryByText('Map — coming soon')).toBeNull();
    expect(screen.queryByText('Agreed public meeting place')).toBeNull();
  });

  it('the session screen shows the place, not the city, as the meetup location', async () => {
    await show(Active, { viewerIsTraveler, status: 'in_progress', startedAt: '2099-03-01T10:00:00Z' });
    expect(beside('Meetup location').getByText(PLACE)).toBeTruthy();
    expect(beside('Meetup location').queryByText('Lisbon')).toBeNull();
  });
});

it('the terms of an exact appointment are still called agreed', async () => {
  await show(BookingDetail, { quoteVersion: 1, generation: 1, startTime: '10:00', timeZone: 'Europe/Lisbon', buddyAccepted: false });
  expect(beside('Agreed public meeting place').getByText(PLACE)).toBeTruthy();
});

it("the Buddy's request list shows the place and the city", async () => {
  await show(Requests);
  expect(beside('Meeting place').getByText(PLACE)).toBeTruthy();
  expect(beside('City').getByText('Lisbon')).toBeTruthy();
});

it("the Buddy's sessions show the place", async () => {
  await show(Sessions, { status: 'scheduled' });
  expect(screen.getByText(new RegExp(PLACE))).toBeTruthy();
});

describe('a booking from before the place was stored', () => {
  const old = { meetingPlace: undefined };
  it('names the city, and no meeting place', async () => {
    await show(BookingDetail, old);
    expect(beside('Map — coming soon').getByText('Lisbon')).toBeTruthy();
    expect(screen.queryByText('Meeting place')).toBeNull();
  });
  it('names the city on the session screen', async () => {
    await show(Active, { ...old, status: 'in_progress', startedAt: '2099-03-01T10:00:00Z' });
    expect(beside('Meetup location').getByText('Lisbon')).toBeTruthy();
  });
  it("names only the city in the Buddy's lists", async () => {
    await show(Requests, old);
    expect(beside('City').getByText('Lisbon')).toBeTruthy();
    expect(screen.queryByText('Meeting place')).toBeNull();
    await screen.unmount();
    await show(Sessions, { ...old, status: 'scheduled' });
    expect(screen.getByText(/Lisbon/)).toBeTruthy();
  });
});
