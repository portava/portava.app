/**
 * A guide proposes a start time, in an answer to a request or in an offer: the form shows the hour as it is, and what
 * is sent is the hour that was chosen.
 *
 * On the clock of a phone (phoneClock.ts): with Node's own clock this is right also when it is an hour off on a phone.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { phoneDate, turnWheel, wheelShows, type WheelProps } from '../../../src/lib/__tests__/phoneClock.ts';

let mockWheel: WheelProps | null = null;
// NOTE: exhaustive; the real one draws the phone's own wheel. This one keeps what the field gave it.
jest.mock('@react-native-community/datetimepicker', () => ({ __esModule: true, default: (props: WheelProps) => { mockWheel = props; return null; } }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ requestId: 'req-1' }),
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getDashboardRequests: jest.fn(), getBuddyBlockedDates: jest.fn(async () => ({ ok: true, data: { blocked: [] } })), suggestChanges: jest.fn(async () => ({ ok: true, data: {} })), createBuddyOffer: jest.fn(async () => ({ ok: true, data: {} })),
}));

import * as service from '../../../src/services/rentABuddy';
import Requests from '../buddy-dashboard/requests';
import BuddyOffer from '../buddy-dashboard/offer';

const RealDate = Date, on = (name: string) => (service as unknown as Record<string, jest.Mock>)[name]!;
let zone = 'UTC';
afterEach(async () => { await cleanup(); globalThis.Date = RealDate; on('suggestChanges').mockClear(); on('createBuddyOffer').mockClear(); });
const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const press = async (text: string) => { await fireEvent.press(screen.getByText(text)); await settle(); };
const turn = (to: string) => act(async () => { turnWheel(mockWheel!, zone, to); });
const hour = () => wheelShows(mockWheel!, zone).slice(11);

const booking = {
  id: 'bk-1', buddyId: 'bp', travelerId: 't', packageId: null, tripId: null, bookingDate: '2099-06-01', startTime: '10:00', durationH: 2, groupSize: 1, city: 'Hanoi', category: 'city', notes: null,
  totalUsd: 60, status: 'pending', cancelledAt: null, confirmedAt: null, completedAt: null, createdAt: '2099-01-01T00:00:00Z', updatedAt: '2099-01-01T00:00:00Z', routePlan: [], telegraphThreadId: null,
};

// Vietnam, the United Kingdom, Ireland, Portugal and Malaysia had another clock in 1970 than today; the United States did not.
describe.each(['Asia/Ho_Chi_Minh', 'Europe/London', 'Europe/Dublin', 'Europe/Lisbon', 'Asia/Kuala_Lumpur', 'America/New_York'])('on a phone in %s', (place) => {
  beforeEach(() => { zone = place; globalThis.Date = phoneDate(place); });

  it('a suggested change starts from the hour of the booking and sends the one chosen', async () => {
    on('getDashboardRequests').mockResolvedValue({ ok: true, data: { requests: [booking] } });
    await render(<Requests />); await settle();
    await press('Suggest changes');
    const shown = () => [...screen.getAllByText(/^10:00 AM · 2h/), ...screen.getAllByText('10:00 AM')]; // on the card with its length, and in the field of the form
    expect(shown()).toHaveLength(2);
    await fireEvent.press(shown()[1]); await settle();
    expect(hour()).toBe('10:00');
    await turn('10:00'); // set to what it was
    expect(shown()).toHaveLength(2);
    await turn('14:30');
    expect(screen.getByText('2:30 PM')).toBeTruthy();
    await press('Send suggestion');
    expect(on('suggestChanges')).toHaveBeenCalledWith('bk-1', expect.objectContaining({ proposedDate: '2099-06-01', proposedTime: '14:30' }));
  });

  it('an offer sends the hour chosen, and shows it', async () => {
    await render(<BuddyOffer />); await settle();
    await press('City Tour');
    await fireEvent.changeText(screen.getByPlaceholderText('e.g. 75'), '75');
    await press('Select date'); await turn('2099-06-01'); await press('Done');
    await press('Select time'); await turn('08:15');
    expect(screen.getByText('8:15 AM')).toBeTruthy();
    expect(hour()).toBe('08:15');
    await press('Send offer');
    expect(on('createBuddyOffer')).toHaveBeenCalledWith('req-1', expect.objectContaining({ proposedDate: '2099-06-01', proposedTime: '08:15' }));
  });
});
