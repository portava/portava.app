/** Nobody can book themselves: said before a form is filled in, not by the refusal at its end. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

const mockMe = { userId: 'me', isAuthed: true, configured: true, loading: false };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ id: 'bp', buddyId: 'bp' }),
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/context/SessionContext', () => ({ ...jest.requireActual('../../../src/context/SessionContext'), useSession: () => mockMe }));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'), getBuddyProfile: jest.fn(), getBuddyBlockedDates: jest.fn(),
}));

import { router } from 'expo-router';
import * as service from '../../../src/services/rentABuddy';
import Profile from '../buddy/[id]';
import Checkout from '../checkout';

const profileOf = (userId: string) => ({
  id: 'bp', userId, displayName: 'Lab Buddy', city: 'Tokyo', country: 'Japan', bio: null, languages: [], categories: ['city'], specialties: [], publicMeetupZones: [], hourlyRateUsd: 25,
  averageRating: null, reviewCount: 0, verified: false, status: 'active', galleryUrls: [], coverPhotoUrl: null, avatarUrl: null,
});
const show = async (page: React.ReactElement, userId: string) => {
  jest.mocked(service.getBuddyProfile).mockResolvedValue({ ok: true, data: { buddy: profileOf(userId), packages: [], addons: [], availability: [], reviews: [], savedByMe: false } } as never);
  jest.mocked(service.getBuddyBlockedDates).mockResolvedValue({ ok: true, data: { blocked: [] } } as never);
  await render(page);
};

it('my own profile leads to my dashboard', async () => {
  await show(<Profile />, 'me');
  await fireEvent.press(await screen.findByRole('button', { name: 'Your dashboard' }));
  expect(router.push).toHaveBeenCalledWith('/(rent-a-buddy)/buddy-dashboard');
  expect(screen.queryByText('Book Now')).toBeNull();
});

it("somebody else's profile can be booked", async () => {
  await show(<Profile />, 'someone');
  expect(await screen.findByRole('button', { name: 'Book Now' })).toBeTruthy();
});

it('checkout for myself says so instead of showing the form', async () => {
  await show(<Checkout />, 'me');
  expect(await screen.findByText('You cannot book yourself as a Buddy.')).toBeTruthy();
  expect(screen.queryByText('Request Booking')).toBeNull();
});

it('can show a recovered profile while its calendar is still pending', async () => {
  const read = jest.mocked(service.getBuddyProfile).mockClear();
  read.mockResolvedValueOnce({ ok: false, error: 'no_answer', transportFailed: true } as never);
  jest.mocked(service.getBuddyBlockedDates).mockImplementationOnce(() => new Promise(() => {}));
  await show(<Profile />, 'me');
  expect(await screen.findByRole('button', { name: 'Your dashboard' })).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
});
