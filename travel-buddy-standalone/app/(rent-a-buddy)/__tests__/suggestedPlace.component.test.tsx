/**
 * A Buddy suggests another meeting place. The form started with the city in that field and sent it along with every
 * suggestion, and the server did nothing with it. Now it starts with the place of the booking, sends only another one,
 * and once the traveller has accepted it both screens of the session show the place and not the city.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import * as api from '../../../src/services/rentABuddy';
import Active from '../active';
import Requests from '../buddy-dashboard/requests';
import Sessions from '../buddy-dashboard/sessions';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ id: 'bk-1', bookingId: 'bk-1' }),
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
/** The real picker is a full page; this one gives the place that a test has set. */
let mockPicked: object;
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({
  ...jest.requireActual('../../../src/components/selectors/GlobalPlacePicker'),
  GlobalPlacePicker: (props: any) => {
    const { createElement } = require('react'), { Pressable } = require('react-native');
    return props.visible ? createElement(Pressable, { testID: 'pick-place', onPress: () => { props.onSelect(mockPicked); props.onClose(); } }) : null;
  },
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getBooking: jest.fn(), getBuddyBlockedDates: jest.fn(), getDashboardRequests: jest.fn(), listMyBuddySessions: jest.fn(), suggestChanges: jest.fn(),
}));

const MUSEUM = 'Museum entrance, by the clock';
const on = (name: keyof typeof api) => api[name] as unknown as jest.Mock;
const ok = (data: unknown) => ({ ok: true, data });
const booking = (over: object = {}) => ({
  id: 'bk-1', buddyId: 'bp', travelerId: 't', packageId: null, tripId: null, bookingDate: '2099-03-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Lisbon',
  category: 'city', notes: null, totalUsd: 60, status: 'requested', cancelledAt: null, confirmedAt: null, completedAt: null, createdAt: '2099-01-01T00:00:00Z',
  updatedAt: '2099-01-01T00:00:00Z', routePlan: [], telegraphThreadId: null, viewerIsTraveler: true, ...over,
});
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const press = async (what: ReturnType<typeof screen.getByText>) => { await fireEvent.press(what); await settle(); };
const field = () => within(screen.getByLabelText('Meetup location'));
const choose = async (place: object) => { mockPicked = place; await press(screen.getByLabelText('Meetup location')); await press(screen.getByTestId('pick-place')); };
const sent = () => on('suggestChanges').mock.calls.at(-1);
const alerts = () => (Alert.alert as jest.Mock).mock.calls.map(([title, body]) => `${title}: ${body}`);

async function openForm(over: object = {}) {
  on('getDashboardRequests').mockResolvedValue(ok({ requests: [booking(over)] }));
  await render(<Requests />); await settle();
  await press(screen.getByText('Suggest changes'));
}

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  on('getBuddyBlockedDates').mockResolvedValue(ok({ blocked: [] }));
  on('suggestChanges').mockReset().mockResolvedValue(ok({ ok: true }));
});
afterEach(() => jest.restoreAllMocks());

describe('the form', () => {
  it('starts with the place of the booking, and does not send it when it stays', async () => {
    await openForm({ meetingPlace: MUSEUM });
    expect(field().getByText(MUSEUM)).toBeTruthy();
    await press(screen.getByText('Send suggestion'));
    expect(sent()).toEqual(['bk-1', { proposedDate: '2099-03-01', proposedTime: '10:00', proposedDurationH: 2, proposedLocation: undefined, message: undefined }]);
  });

  it('does not take the city for a place: a booking without one starts empty, and the city is not sent when it is chosen', async () => {
    await openForm();
    expect(field().queryByText('Lisbon')).toBeNull();
    expect(field().getByText('Suggest a public place (optional)')).toBeTruthy();
    await choose({ type: 'city', name: 'Lisbon', city: 'Lisbon' });
    await press(screen.getByText('Send suggestion'));
    expect(sent()![1].proposedLocation).toBeUndefined();
  });

  it('sends another place, and the choice can be taken back', async () => {
    await openForm({ meetingPlace: MUSEUM });
    await choose({ type: 'landmark', name: 'Café  Rossio', city: 'Lisbon' });
    expect(field().queryByText(MUSEUM)).toBeNull();
    await press(screen.getByText('Don’t change the place'));
    expect(field().getByText(MUSEUM)).toBeTruthy();
    expect(screen.queryByText('Don’t change the place')).toBeNull();
    await choose({ type: 'landmark', name: 'Café  Rossio', city: 'Lisbon' });
    await press(screen.getByText('Send suggestion'));
    expect(sent()![1].proposedLocation).toBe('Café Rossio, Lisbon');
    expect(alerts()).toEqual([expect.stringMatching(/^Suggestion sent: /)]);
  });

  it('has no such field for a layover, whose place is chosen when it is booked', async () => {
    await openForm({ category: 'layover', meetingPlace: 'Arrivals hall' });
    expect(screen.getByText('Send suggestion')).toBeTruthy();
    expect(screen.queryByText('Meetup location')).toBeNull();
  });

  it.each([
    ['invalid_location', /public place.*Choose another place/],
    ['policy_violation', /The meeting place has words.*can limit your account/],
  ])('says why the server refused a place, and keeps what was typed: %s', async (error, why) => {
    on('suggestChanges').mockResolvedValue({ ok: false, error });
    await openForm({ meetingPlace: MUSEUM });
    await choose({ type: 'city', name: 'My apartment', city: 'My apartment' }); // the picker files typed words as a city
    await fireEvent.changeText(screen.getByPlaceholderText('Explain the suggested change…'), 'Closed that day');
    await press(screen.getByText('Send suggestion'));
    expect(alerts()).toEqual([expect.stringMatching(why)]);
    await press(screen.getByText('Suggest changes'));
    expect(field().getByText('My apartment')).toBeTruthy();
    expect(screen.getByDisplayValue('Closed that day')).toBeTruthy();
  });
});

describe('an accepted place', () => {
  it('stands on the session screen instead of the city', async () => {
    on('getBooking').mockResolvedValue(ok({ booking: booking({ meetingPlace: MUSEUM, status: 'in_progress', startedAt: '2099-03-01T10:00:00Z' }) }));
    await render(<Active />); await settle();
    const block = within(screen.getByText('Meetup location').parent!);
    expect(block.getByText(MUSEUM)).toBeTruthy();
    expect(block.queryByText('Lisbon')).toBeNull();
  });

  it("stands in the Buddy's sessions, as the server sends it", async () => {
    const row = { id: 'bk-1', buddy_id: 'bp', traveler_id: 't', booking_date: '2099-03-01', city: 'Lisbon', meeting_place: MUSEUM, category: 'city', status: 'scheduled', duration_h: 2, group_size: 1 };
    const fetched = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url) => new Response(JSON.stringify({ requests: String(url).includes('status=scheduled') ? [row] : [], total: 0 }), { status: 200, headers: { 'content-type': 'application/json' } }));
    on('listMyBuddySessions').mockImplementation(jest.requireActual<typeof api>('../../../src/services/rentABuddy').listMyBuddySessions);
    await render(<Sessions />); await settle();
    expect(fetched).toHaveBeenCalled();
    expect(screen.getByText(new RegExp(MUSEUM))).toBeTruthy();
  });
});
