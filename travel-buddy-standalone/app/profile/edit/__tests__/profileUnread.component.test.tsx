/**
 * The profile settings pages when the saved values cannot be read.
 *
 * Each page used to show its empty form: no name, no interests, no photo, and a
 * Save button that never came on. Travel Profile went further. With the
 * preferences unread it showed its defaults as the person's own, and the next
 * save sent them. Now each page says that it could not load and offers a retry,
 * and the form appears only with what was read.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import About from '../about.tsx';
import HomeBase from '../home-base.tsx';
import Identity from '../identity.tsx';
import Interests from '../interests.tsx';
import Languages from '../languages.tsx';
import Photos from '../photos.tsx';
import TravelProfile from '../travel-profile.tsx';
import { getMyProfile, updateMyProfile } from '../../../../src/services/profile.ts';
import { fetchPreferences, patchPreferences } from '../../../../src/services/intelligence.ts';

let mockPick: string | undefined;
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: () => ({ pick: mockPick }),
  useNavigation: () => ({ addListener: () => jest.fn() }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../../src/services/profile', () => ({
  ...jest.requireActual('../../../../src/services/profile'),
  getMyProfile: jest.fn(),
  updateMyProfile: jest.fn(),
}));
jest.mock('../../../../src/services/intelligence', () => ({
  ...jest.requireActual('../../../../src/services/intelligence'),
  fetchPreferences: jest.fn(),
  patchPreferences: jest.fn(),
}));
// NOTE: exhaustive stub — the pages mount without touching the GPS.
jest.mock('../../../../src/services/location', () => ({ getCurrentGps: jest.fn(), reverseGeocodeToPlace: jest.fn() }));
// NOTE: exhaustive stub — no GPS button is pressed here.
jest.mock('../../../../src/services/identityGpsFill', () => ({ runIdentityGpsFill: jest.fn() }));
// NOTE: exhaustive stub — a heavy place picker that is not under test.
jest.mock('../../../../src/components/ManualCityPicker', () => ({ ManualCityPicker: () => null }));
jest.mock('../../../../src/components/ui/KeyboardSafeView', () => {
  const R = require('react');
  const { View } = require('react-native');
  const Plain = ({ children }: { children: React.ReactNode }) => R.createElement(View, null, children);
  return { KeyboardSafeView: Plain, KeyboardSafeScrollView: Plain };
});
// NOTE: exhaustive stub — inset hooks have no native side under jest.
jest.mock('../../../../src/hooks/useBottomInset', () => ({
  PlainBottomFiller: () => null, useBottomInset: () => 0, useLayoverAwareBottomInset: () => 0,
}));

const read = getMyProfile as jest.Mock;
const save = updateMyProfile as jest.Mock;
const readPrefs = fetchPreferences as jest.Mock;
const savePrefs = patchPreferences as jest.Mock;
const PROFILE = {
  id: 'me', name: 'Mira', displayName: 'Mira', username: 'mira', bio: 'Slow traveller.', dateOfBirth: null,
  homeCity: 'Lisbon', homeCountry: 'Portugal', currentCity: 'Porto', spokenLanguages: ['Thai'],
  interests: ['food'], travelStyles: ['adventure'], travelStyle: null, avatarUrl: null, coverPhotoUrl: null,
  travelPace: null, budgetStyle: null, comfortLevel: null, planningStyle: null, lookingFor: [], openToMeet: false,
  travelGroupStyle: [], availabilityTags: [],
};
const FAILED = 'This page could not be loaded. Nothing you saved was changed.';

beforeEach(() => {
  jest.clearAllMocks();
  mockPick = undefined;
  readPrefs.mockResolvedValue({ ok: true, data: { explicit: null } });
});

describe.each([
  ['About Me', About],
  ['Home Base', HomeBase],
  ['Identity', Identity],
  ['Interests', Interests],
  ['Languages', Languages],
  ['Photos & Appearance', Photos],
  ['Travel Profile', TravelProfile],
] as const)('%s', (title, Page) => {
  it.each([
    ['an answer that says it failed', () => read.mockResolvedValueOnce({ ok: false, errorKind: 'server_error', message: 'x' })],
    ['a read that throws', () => read.mockRejectedValueOnce(new Error('offline'))],
  ])('says so after %s, and shows the form once a retry worked', async (_how, fail) => {
    fail();
    read.mockResolvedValue({ ok: true, data: PROFILE });
    await render(<Page />);
    await screen.findByText(FAILED);
    expect(screen.getByRole('header', { name: title })).toBeTruthy();
    expect(screen.queryByText('Save changes')).toBeNull();
    expect(screen.queryByText('Save')).toBeNull();

    await fireEvent.press(screen.getByText('Try again'));
    await waitFor(() => expect(screen.queryByText(FAILED)).toBeNull());
    await waitFor(() => expect(screen.queryAllByText(/^Save/).length).toBeGreaterThan(0));
    expect(read).toHaveBeenCalledTimes(2);
    expect(save).not.toHaveBeenCalled();
  });
});

it('Travel Profile shows no preferences of its own making, and sends none', async () => {
  read.mockResolvedValue({ ok: true, data: PROFILE });
  readPrefs.mockResolvedValueOnce({ ok: false, error: 'unavailable' });
  readPrefs.mockResolvedValue({ ok: true, data: { explicit: { pace: 'packed', interests: ['Food'] } } });
  await render(<TravelProfile />);
  await screen.findByText(FAILED);
  expect(screen.queryByText(/balanced/i)).toBeNull();

  await fireEvent.press(screen.getByText('Try again'));
  await waitFor(() => expect(screen.queryByText(FAILED)).toBeNull());
  expect(screen.getAllByText(/packed/i).length).toBeGreaterThan(0);
  expect(savePrefs).not.toHaveBeenCalled();
});

it.each([
  ['avatar', 'Profile photo', 'Cover photo'],
  ['cover', 'Cover photo', 'Profile photo'],
])('opens only the %s picker when arriving from Passport', async (pick, shown, hidden) => {
  mockPick = pick;
  read.mockResolvedValue({ ok: true, data: PROFILE });
  await render(<Photos />);
  expect(await screen.findByText(shown)).toBeTruthy();
  expect(screen.queryByText(hidden)).toBeNull();
  expect(save).not.toHaveBeenCalled();
});
