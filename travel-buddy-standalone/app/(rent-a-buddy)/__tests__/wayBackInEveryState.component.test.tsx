/**
 * A Buddy page shows its title and a way back from the first moment: while the server does not answer, and when the page
 * gave up waiting. The real services run; only `fetch` is faked, and it never answers.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — expo-router's real module needs a navigator.
jest.mock('expo-router', () => {
  const router = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true };
  return {
    router, useRouter: () => router,
    useLocalSearchParams: () => ({ requestId: 'req-1', id: 'one', bookingId: 'one', buddyId: 'one' }),
    useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/adminApi.ts', () => ({ ...jest.requireActual('../../../src/services/adminApi.ts'), freshToken: async () => 'synthetic' }));
jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ userId: 'traveler', isAuthed: true, configured: true, loading: false }),
}));

import { router } from 'expo-router';
import Active from '../active';
import Apply from '../become/apply';
import Booking from '../booking/[id]';
import BuddyProfile from '../buddy/[id]';
import Checkout from '../checkout';
import Offers from '../offers';
import Addons from '../buddy-dashboard/addons';
import Availability from '../buddy-dashboard/availability';
import Calendar from '../buddy-dashboard/availability-calendar';
import Dashboard from '../buddy-dashboard/index';
import Earnings from '../buddy-dashboard/earnings';
import Ledger from '../buddy-dashboard/earnings-ledger';
import MeetupSpot from '../buddy-dashboard/meetup-pin';
import OfferCreate from '../buddy-dashboard/offer-create';
import Packages from '../buddy-dashboard/packages';
import RequestsInbox from '../buddy-dashboard/requests-inbox';

const PAGES: ReadonlyArray<[title: string, Page: React.ComponentType]> = [
  ['Buddy Offers', Offers], ['My Dashboard', Dashboard], ['Traveler Requests', RequestsInbox], ['Earnings', Earnings],
  ['Earnings', Ledger], ['Packages', Packages], ['Add-ons', Addons], ['Availability', Availability], ['Availability', Calendar],
  ['Meetup spot', MeetupSpot], ['Create Offer', OfferCreate], ['Book a Buddy', Checkout], ['Booking', Booking],
  ['Buddy profile', BuddyProfile], ['Session', Active],
];

const realFetch = globalThis.fetch;
beforeEach(() => {
  jest.useFakeTimers();
  globalThis.fetch = jest.fn(() => new Promise<never>(() => {}));
  (router.back as jest.Mock).mockClear();
});
afterEach(() => { jest.useRealTimers(); globalThis.fetch = realFetch; });
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const goBack = async () => {
  await fireEvent.press(screen.getByTestId('icon-ArrowLeft'));
  expect(router.back).toHaveBeenCalledTimes(1);
  (router.back as jest.Mock).mockClear();
};

/** The last word of a title may stand in a text of its own; the heading says the whole of it. */
const titled = (title: string) => screen.queryByRole('header', { name: title }) ?? screen.getByText(title);

it.each(PAGES)('%s: can be left while it loads and after it failed', async (title, Page) => {
  await render(<Page />);
  await wait(1_000);
  expect(screen.getByText(/^(Loading|Checking)/)).toBeTruthy();
  expect(titled(title)).toBeTruthy();
  await goBack();

  await wait(16_000);
  expect(screen.queryByText(/^(Loading|Checking)/)).toBeNull();
  expect(screen.getByText('Try again')).toBeTruthy();
  expect(titled(title)).toBeTruthy();
  await goBack();
});

it('offers nothing in the header that needs what was not read', async () => {
  await render(<Packages />); await wait(16_000);
  expect(screen.queryByTestId('icon-Plus')).toBeNull();
  await screen.rerender(<Calendar />); await wait(16_000);
  expect(screen.queryByTestId('icon-Save')).toBeNull(); // it would write settings that nobody has seen
  await screen.rerender(<Dashboard />); await wait(16_000);
  expect(screen.queryByText('Available Now')).toBeNull();
  expect(screen.queryByText('Application under review')).toBeNull(); // nothing is known about the application
});

it('the application form can be left while the profile is checked', async () => {
  await render(<Apply />);
  await wait(1_000);
  expect(screen.getByText('Checking your profile…')).toBeTruthy();
  await fireEvent.press(screen.getByText('Back'));
  expect(router.back).toHaveBeenCalledTimes(1);
});
