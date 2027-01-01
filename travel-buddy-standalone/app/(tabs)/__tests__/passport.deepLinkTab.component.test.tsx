/**
 * Passport — deep-link tab initialization
 *
 * A deep link (e.g. StampEarnedToast's `router.push('/(tabs)/passport?tab=stamps')`)
 * must land the Passport screen directly on the requested tab, not always on
 * the default "Postcards" tab. Also confirms an absent/invalid `tab` param
 * falls back to the default without crashing.
 *
 * Run with: pnpm test:component
 */

import React from 'react';
import { router } from 'expo-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { PassportStampsFullView } from '../../../src/components/passport/PassportStampsFullView.tsx';
import PassportScreen from '../../../app/(tabs)/passport.tsx';
import { makePassportMock, MINIMAL_OWN_PROFILE } from '../../../src/components/__tests__/testUtils.ts';

let mockSearchParams: Record<string, string | undefined> = {};

// ── expo-router — intentionally exhaustive ───────────────────────────────────
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: {
    setParams: jest.fn(),
    push:     jest.fn(),
    replace:  jest.fn(),
    back:     jest.fn(),
    navigate: jest.fn(),
    dismiss:  jest.fn(),
  },
  useRouter:            () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => mockSearchParams,
  usePathname:          () => '/',
  useSegments:          () => [],
  useFocusEffect: (cb: () => (() => void) | void) => {
    require('react').useEffect(() => { cb(); }, []);
  },
  useNavigation: () => ({
    navigate:    jest.fn(),
    goBack:      jest.fn(),
    setOptions:  jest.fn(),
    addListener: (_e: unknown, _cb: unknown) => () => {},
  }),
  Link:     ({ children }: { children: React.ReactNode }) => children,
  Redirect: (_props: { href: unknown }) => null,
  Stack:    { Screen: (_props: unknown) => null },
  Tabs:     { Screen: (_props: unknown) => null },
}));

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

// ── usePassport ───────────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — calls Supabase and full network stack.
jest.mock('../../../src/hooks/usePassport', () => ({
  usePassport: jest.fn(),
  isProfileStaleSince: jest.fn(() => false),
  markProfileStale: jest.fn(),
}));

// ── Tab content stubs — render a unique marker so the active tab is
// unambiguous without depending on internal testIDs. ─────────────────────────
jest.mock('../../../src/components/PostcardsTab', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return { PostcardsTab: () => React.createElement(Text, null, 'STUB_POSTCARDS_TAB') };
});
jest.mock('../../../src/components/StampsTab', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return { StampsTab: (props: unknown) => { mockStampTabProps = props; return React.createElement(Text, null, 'STUB_STAMPS_TAB'); } };
});

import { usePassport } from '../../../src/hooks/usePassport';

let mockStampTabProps: unknown;
let mockPassportViewer = MINIMAL_OWN_PROFILE.id;
// NOTE: Only change the viewer identity. No auth or native storage is used.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: mockPassportViewer, isAuthed: true, signOut: jest.fn() }),
}));
// NOTE: Only expose the collection's real open action for this navigation test.
jest.mock('../../../src/components/passport/PassportStampCollection', () => {
  const React = require('react');
  const { Pressable } = require('react-native');
  return { PassportStampCollection: ({ onViewAll }: { onViewAll: () => void }) =>
    React.createElement(Pressable, { testID: 'open-all-stamps', onPress: onViewAll }) };
});

beforeEach(() => {
  mockPassportViewer = MINIMAL_OWN_PROFILE.id;
  jest.clearAllMocks();
  mockSearchParams = {};
  (usePassport as jest.Mock).mockReturnValue(
    makePassportMock({ profile: MINIMAL_OWN_PROFILE }),
  );
});

describe('Passport screen — ?tab= deep-link initialization', () => {
  it('lands on the Stamps tab when opened via ?tab=stamps', async () => {
    mockSearchParams = { tab: 'stamps' };
    await render(<PassportScreen />);
    expect(screen.getByText('STUB_STAMPS_TAB')).toBeTruthy();
    expect(screen.queryByText('STUB_POSTCARDS_TAB')).toBeNull();
  });

  it('falls back to the Postcards tab when no tab param is present', async () => {
    mockSearchParams = {};
    await render(<PassportScreen />);
    expect(screen.getByText('STUB_POSTCARDS_TAB')).toBeTruthy();
    expect(screen.queryByText('STUB_STAMPS_TAB')).toBeNull();
  });

  it('falls back to the Postcards tab when given an invalid tab param', async () => {
    mockSearchParams = { tab: 'not-a-real-tab' };
    await render(<PassportScreen />);
    expect(screen.getByText('STUB_POSTCARDS_TAB')).toBeTruthy();
    expect(screen.queryByText('STUB_STAMPS_TAB')).toBeNull();
  });
});

it('keeps the stamp grid and a named close button available in the full-screen view', async () => {
  const close = jest.fn();
  await render(<PassportStampsFullView visible onClose={close} stamps={[]} isOwner totalCount={3} />);
  expect(screen.getByText('STUB_STAMPS_TAB')).toBeTruthy();
  expect(screen.getByText('3 collected')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Close stamps' }));
  expect(close).toHaveBeenCalledTimes(1);
});

it('shared stamp page closes the collection on a viewer change and keeps the new viewer separate', async () => {
  const state = makePassportMock({ profile: MINIMAL_OWN_PROFILE });
  const stampsNew = [{ id: 'only-this-account' }];
  (usePassport as jest.Mock).mockReturnValue({ ...state, stampsNew, stampsTotal: 200 });
  await render(<PassportScreen />);
  // The stamps lie open on the page; the heading still folds them away.
  expect(screen.getByRole('button', { name: 'Stamp collection', expanded: true })).toBeTruthy();
  await fireEvent.press(screen.getByTestId('open-all-stamps'));
  expect(screen.getByRole('button', { name: 'Close stamps' })).toBeTruthy();
  expect(mockStampTabProps).toEqual(expect.objectContaining({
    data: stampsNew, dataTotal: 200, onLoadMore: state.loadMoreStamps, onStampUpdated: state.updateStamp,
    isOwner: true, viewingUserId: MINIMAL_OWN_PROFILE.id,
  }));
  mockPassportViewer = 'second-viewer';
  (usePassport as jest.Mock).mockReturnValue(makePassportMock({ profile: { ...MINIMAL_OWN_PROFILE, id: mockPassportViewer } }));
  await screen.rerender(<PassportScreen />);
  expect(screen.queryByRole('button', { name: 'Close stamps' })).toBeNull();
});

it('opens the correct profile editor from each owner shortcut', async () => {
  (usePassport as jest.Mock).mockReturnValue(
    makePassportMock({ profile: { ...MINIMAL_OWN_PROFILE, bio: null } }),
  );
  await render(<PassportScreen />);
  for (const [label, route] of [
    ['Change profile photo', '/profile/edit/photos?pick=avatar'],
    ['Profile photo', '/profile/edit/photos'],
    ['Add a bio', '/profile/edit/identity'],
    ['Edit Profile', '/profile/edit'],
  ]) {
    await fireEvent.press(screen.getByLabelText(label));
    expect(router.push).toHaveBeenLastCalledWith(route);
  }
  await fireEvent.press(screen.getByLabelText('Passport menu'));
  await fireEvent.press(screen.getByTestId('owner-menu-change-cover'));
  await waitFor(() => expect(router.push).toHaveBeenLastCalledWith('/profile/edit/photos?pick=cover'));
});

it('reveals My Posts from the menu even if the tab section is hidden', async () => {
  const profile = { ...MINIMAL_OWN_PROFILE, passportHiddenSections: ['tabs'] };
  (usePassport as jest.Mock).mockReturnValue(makePassportMock({ profile }));
  await render(<PassportScreen />);
  expect(screen.queryByText('STUB_POSTCARDS_TAB')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Passport menu'));
  await fireEvent.press(screen.getByTestId('owner-menu-my-posts'));
  expect(screen.getByText('STUB_POSTCARDS_TAB')).toBeTruthy();
  expect(profile.passportHiddenSections).toEqual(['tabs']);
});
