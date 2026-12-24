/**
 * A Roam page that has nothing to show for this person (signed out, or switched off) keeps its title and the back button
 * of its header. The double below draws what the library's header draws for a page that lies on another one.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

const mockSession: { userId: string | null } = { userId: null };
// NOTE: intentionally exhaustive — expo-router's real module needs a navigator.
jest.mock('expo-router', () => {
  const { Pressable, Text } = jest.requireActual('react-native');
  const router = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true };
  return {
    router,
    Stack: { Screen: ({ options }: { options: { title?: string; headerShown?: boolean } }) => options?.headerShown
      ? <><Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} /><Text>{options.title}</Text></>
      : null },
    useLocalSearchParams: () => ({ id: 'outing-1', token: 'offer-1' }),
    useFocusEffect: () => {},
  };
});
jest.mock('../../../context/SessionContext', () => ({ ...jest.requireActual('../../../context/SessionContext'), useSession: () => mockSession }));
jest.mock('../../../context/FeatureFlagsContext', () => ({
  ...jest.requireActual('../../../context/FeatureFlagsContext'), useFeatureFlags: () => ({ isEnabled: () => false }),
}));

import { router } from 'expo-router';
import RoamCalendar from '../../../../app/roam/calendar.tsx';
import LivePlans from '../../../../app/roam/live-plans.tsx';
import OutingOffer from '../../../../app/roam/offer/[token].tsx';
import OutingDetail from '../../../../app/roam/outing/[id].tsx';
import OutingRecap from '../../../../app/roam/recap/[id].tsx';

it.each<[name: string, Page: React.ComponentType, userId: string | null, title: string, says: string]>([
  ['Live Plans, signed out', LivePlans, null, 'Live Plans', 'Live Plans are unavailable.'],
  ['Live Plans, switched off', LivePlans, 'me', 'Live Plans', 'Live Plans are unavailable.'],
  ['an offer, signed out', OutingOffer, null, 'Your outing offer', 'Sign in to review your offer.'],
  ['an offer, switched off', OutingOffer, 'me', 'Your outing offer', 'Outing offers are unavailable.'],
  ['the calendar', RoamCalendar, null, 'Roam calendar', 'Sign in to see saved outings.'],
  ['an outing', OutingDetail, null, 'Outing details', 'Sign in to view this outing.'],
  ['a recap', OutingRecap, null, 'Outing recap', 'Sign in to view this recap.'],
])('%s', async (_name, Page, userId, title, says) => {
  mockSession.userId = userId;
  (router.back as jest.Mock).mockClear();
  await render(<Page />);
  expect(screen.getByText(says)).toBeTruthy();
  expect(screen.getByText(title)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(router.back).toHaveBeenCalledTimes(1);
});
