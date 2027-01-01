import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet, View } from 'react-native';
import { useBottomInset } from '../../src/hooks/useBottomInset.ts';
import { NavBarFiller } from '../../src/hooks/useNavBarCollapse.ts';
import { router } from 'expo-router';

// jest only permits a `mock`-prefixed out-of-scope variable inside a mock factory.
let mockWallFlagOn = false;
const mockWallRoute = jest.fn();
let mockDimensions = { width: 390, height: 844, scale: 3, fontScale: 1 };
let mockPathname = '/';
let mockDesktop = false;
let mockCity: string | null = null;
let mockUserId = 'viewer-a'; let mockAuthed = true; const mockDispatch = jest.fn();
const mockNavigation = { dispatch: mockDispatch };
const mockGetMyProfile = jest.fn().mockResolvedValue({ ok: false, data: null });
let mockProfileChanged: (() => void) | undefined;
let mockSwipe: ((event: { translationX: number; translationY: number; velocityX: number }) => void) | undefined;
const mockPrefetchCounts = jest.fn().mockResolvedValue({});
const mockPrefetchPlaces = jest.fn().mockResolvedValue([]);
jest.mock('../../src/services/discovery.ts', () => ({
  ...jest.requireActual('../../src/services/discovery.ts'),
  getDiscoveryCategoryCountsBatch: (...args: unknown[]) => mockPrefetchCounts(...args),
  getDiscoveryPlaces: (...args: unknown[]) => mockPrefetchPlaces(...args),
}));
jest.mock('react-native-gesture-handler', () => {
  const actual = jest.requireActual('react-native-gesture-handler');
  return { ...actual, GestureDetector: ({ children }: any) => children,
    Gesture: { ...actual.Gesture, Pan: () => {
      const gesture = { minDistance: () => gesture, runOnJS: () => gesture,
        onEnd: (callback: typeof mockSwipe) => { mockSwipe = callback; return gesture; } };
      return gesture;
    } } };
});
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return Object.defineProperty(Object.create(actual), 'useWindowDimensions', { value: () => mockDimensions });
});

// NOTE: exhaustive by design — the flag value is the variable under test, so it must
// be driven per-case rather than read through the real provider's network fetch.
jest.mock('../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: (f: string) => (f === 'wall_enabled' ? mockWallFlagOn : false), loading: false }),
}));

// expo-router's Tabs must be a real component here: the global mock exposes it
// as a plain object, which cannot be rendered as <Tabs>.
jest.mock('expo-router', () => {
  const React2 = require('react');
  const { View } = require('react-native');
  const Tabs: any = ({ children }: any) => React2.createElement(View, null, children);
  Tabs.Screen = (props: any) => {
    if (props.name === 'wall') mockWallRoute(props.options);
    return null;
  };
  return {
    Tabs,
    router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
    usePathname: () => mockPathname, useNavigation: () => mockNavigation,
    useRouter: () => ({ push: jest.fn() }),
    useFocusEffect: () => {},
    Link: ({ children }: any) => children,
  };
});

// NOTE: exhaustive by design — pins the MOBILE branch so the assertions target
// FloatingTabBar. DesktopSidebar is covered by the same NAV list it maps over.
jest.mock('../../src/hooks/useBreakpoint', () => ({ useIsDesktop: () => mockDesktop }));
// NOTE: exhaustive by design — TabLayout renders nothing until authed; a real session
// would require Supabase auth in a test about tab-bar contents.
jest.mock('../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: mockUserId, isAuthed: mockAuthed, loading: false, configured: true }),
}));
// NOTE: exhaustive by design — badge counts are irrelevant here and the real hook polls.
jest.mock('../../src/hooks/useMessaging', () => ({ useUnreadCounts: () => ({ total: 0, refresh: jest.fn() }) }));
// NOTE: exhaustive by design — the real hook starts geolocation watchers.
jest.mock('../../src/hooks/useGeofenceMonitor', () => ({ useGeofenceMonitor: () => {} }));
// NOTE: exhaustive by design — network call behind a tab badge.
jest.mock('../../src/services/messaging', () => ({ getIncomingMessageRequests: async () => [] }));
// NOTE: exhaustive by design — network call behind a tab badge.
jest.mock('../../src/services/trips', () => ({ getPendingTripInvites: async () => [] }));
// NOTE: exhaustive by design — drive own-profile reads without network access.
jest.mock('../../src/services/profile', () => ({ getMyProfile: (...args: unknown[]) => mockGetMyProfile(...args),
  subscribeOwnProfileChanges: (listener: () => void) => { mockProfileChanged = listener; return () => { mockProfileChanged = undefined; }; },
}));
// NOTE: exhaustive by design — header widget, not part of the nav bar under test.
jest.mock('../../src/components/NotificationBell', () => ({ NotificationBell: () => null }));
// NOTE: exhaustive by design — a modal that pulls in the whole create stack.
jest.mock('../../src/components/create/CreateHubSheet', () => ({ CreateHubSheet: () => null }));
// NOTE: exhaustive by design — BlurView needs native code absent under jest.
jest.mock('expo-blur', () => ({ BlurView: ({ children }: any) => children ?? null }));
// NOTE: exhaustive by design — prompt UI unrelated to nav contents.
jest.mock('../../src/components/LocationPermissionPrompt', () => ({ LocationPermissionPrompt: () => null }));
// NOTE: exhaustive by design — the real choice draws the whole place picker; here only its presence counts.
jest.mock('../../src/components/ManualCityPicker', () => ({ ManualCityPicker: () => { const { Text } = require('react-native'); return <Text>city choice</Text>; } }));
// NOTE: exhaustive by design — TabLayout reads resolvedLocation.place.city only to
// prefetch Discovery; a real provider would need device geolocation.
jest.mock('../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    resolvedLocation: { place: { city: mockCity } },
    locationState: { place: { city: mockCity } },
  }),
  LocationProvider: ({ children }: any) => children,
}));
// NOTE: exhaustive by design — insets only; a real provider needs a native host view.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children,
}));

import TabLayout from '../(tabs)/_layout.tsx';
import { onlySignIn } from '../../src/navigation/onlySignIn.ts';
function Clearance() { const inset = useBottomInset(); return <View testID="tab-scroll-clearance" style={{ paddingBottom: inset }}><NavBarFiller /></View>; }

describe('(tabs)/_layout — primary navigation', () => {
  afterEach(() => { mockWallFlagOn = false; mockDimensions = { width: 390, height: 844, scale: 3, fontScale: 1 }; mockPathname = '/'; mockDesktop = false; mockCity = null; mockSwipe = undefined; mockUserId = 'viewer-a'; mockAuthed = true; mockGetMyProfile.mockReset().mockResolvedValue({ ok: false, data: null }); jest.clearAllMocks(); jest.useRealTimers(); });

  it.each([true, false])('routes all five destinations on desktop=%s', async desktop => {
    mockDesktop = desktop;
    await render(<TabLayout />);
    for (const [label, path] of [['Pulse', ''], ['Discovery', 'discovery'], ['Roam', 'media'], ['Buddies', 'rab'], ['Passport', 'passport']]) {
      await fireEvent.press(screen.getByLabelText(label));
      expect(router.push).toHaveBeenLastCalledWith('/(tabs)/' + path);
    }
  });

  for (const desktop of [false, true]) it(`uses the viewer's profile photo for Passport and retains its destination (desktop=${desktop})`, async () => {
    mockDesktop = desktop;
    mockGetMyProfile.mockResolvedValue({ ok: true, data: { id: mockUserId, displayName: 'Maya Chen', username: 'maya', avatarUrl: 'avatars/maya.jpg' } });
    await render(<TabLayout />);
    expect(screen.getByTestId('passport-menu-avatar').props.source).toMatchObject({ uri: 'avatars/maya.jpg' });
    await fireEvent.press(screen.getByLabelText('Passport'));
    expect(router.push).toHaveBeenCalledWith('/(tabs)/passport');
  });

  it('the location question can be answered with a city on every tab: the tab bar brings the choice where the page has none', async () => {
    const view = await render(<TabLayout />);
    const choices: Record<string, number> = {};
    for (const path of ['/', '/discovery', '/media', '/rab', '/passport', '/trips', '/messages']) {
      mockPathname = path;
      await view.rerender(<TabLayout />);
      choices[path] = screen.queryAllByText('city choice').length;
    }
    expect(choices).toEqual({ '/': 0, '/discovery': 0, '/media': 1, '/rab': 1, '/passport': 1, '/trips': 1, '/messages': 1 });
  });

  it('goes to the sign-in page after a sign-out, in one step', async () => {
    const view = await render(<TabLayout />);
    expect(mockDispatch).not.toHaveBeenCalled();
    mockAuthed = false;
    await view.rerender(<TabLayout />);
    expect(mockDispatch.mock.calls).toEqual([[onlySignIn]]);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('does not reload the profile on unrelated navigation, but refreshes on Passport entry', async () => {
    mockGetMyProfile.mockResolvedValue({ ok: true, data: { id: mockUserId, displayName: 'Maya Chen', username: 'maya', avatarUrl: null } });
    const view = await render(<TabLayout />);
    for (const path of ['/discovery', '/trip/demo', '/discovery', '/']) {
      mockPathname = path;
      await view.rerender(<TabLayout />);
    }
    expect(mockGetMyProfile).toHaveBeenCalledTimes(1);
    mockPathname = '/passport';
    await view.rerender(<TabLayout />);
    expect(mockGetMyProfile).toHaveBeenCalledTimes(2);
  });

  it('keeps an in-flight profile response across unrelated screens', async () => {
    let finish: (value: unknown) => void = () => {};
    mockGetMyProfile.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const view = await render(<TabLayout />);
    mockPathname = '/discovery';
    await view.rerender(<TabLayout />);
    await act(async () => finish({ ok: true, data: { id: mockUserId, displayName: 'Maya Chen', username: 'maya', avatarUrl: null } }));
    expect(mockGetMyProfile).toHaveBeenCalledTimes(1);
    expect(screen.getByText('MC')).toBeTruthy();
  });

  it('refreshes after profile editing and uses initials when the photo is removed', async () => {
    mockGetMyProfile.mockResolvedValue({ ok: true, data: { id: mockUserId, displayName: 'Maya Chen', username: 'maya', avatarUrl: 'avatars/maya.jpg' } });
    const view = await render(<TabLayout />);
    mockGetMyProfile.mockResolvedValue({ ok: true, data: { id: mockUserId, displayName: 'Maya Chen', username: 'maya', avatarUrl: null } });
    mockPathname = '/passport';
    await view.rerender(<TabLayout />);
    expect(screen.getByText('MC')).toBeTruthy();
    expect(screen.getByTestId('passport-menu-avatar').props.source).toBeUndefined();
    expect(screen.getByLabelText('Passport').props.accessibilityState.selected).toBe(true);
  });

  it('tries a failed first read again on the next screen change and still finishes onboarding', async () => {
    const view = await render(<TabLayout />);
    expect(mockGetMyProfile).toHaveBeenCalledTimes(1);
    mockGetMyProfile.mockResolvedValue({ ok: true, data: { id: mockUserId, displayName: 'Maya Chen', username: null, avatarUrl: null } });
    mockPathname = '/discovery'; await view.rerender(<TabLayout />);
    expect(mockGetMyProfile).toHaveBeenCalledTimes(2);
    expect(router.replace).toHaveBeenCalledWith('/(auth)/onboarding');
  });

  it('brings the picture by itself once the server answers again, without a change of page, and then stops asking', async () => {
    jest.useFakeTimers();
    try {
      const view = await render(<TabLayout />);
      expect(mockGetMyProfile).toHaveBeenCalledTimes(1);
      mockGetMyProfile.mockResolvedValue({ ok: true, data: { id: mockUserId, displayName: 'Maya Chen', username: 'maya', avatarUrl: null } });
      await act(async () => { await jest.advanceTimersByTimeAsync(2_000); });
      expect(screen.getByText('MC')).toBeTruthy();
      await act(async () => { await jest.advanceTimersByTimeAsync(120_000); });
      expect(mockGetMyProfile).toHaveBeenCalledTimes(2);
      await view.unmount();
    } finally { jest.useRealTimers(); }
  });

  it('keeps an edit whose read is still running when the screen changes', async () => {
    const profile = { id: mockUserId, displayName: 'Maya Chen', username: 'maya', avatarUrl: null };
    mockGetMyProfile.mockResolvedValue({ ok: true, data: profile });
    const view = await render(<TabLayout />);
    let finish: (value: unknown) => void = () => {};
    mockGetMyProfile.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await act(async () => mockProfileChanged?.());
    mockPathname = '/discovery'; await view.rerender(<TabLayout />);
    expect(mockGetMyProfile).toHaveBeenCalledTimes(2);
    await act(async () => finish({ ok: true, data: { ...profile, avatarUrl: 'avatars/new-photo.jpg' } }));
    expect(screen.getByTestId('passport-menu-avatar').props.source).toMatchObject({ uri: 'avatars/new-photo.jpg' });
  });

  it('refreshes an inline display-photo change without requiring tab navigation', async () => {
    mockGetMyProfile.mockResolvedValue({ ok: true, data: { id: mockUserId, displayName: 'Maya Chen', username: 'maya', avatarUrl: null } });
    await render(<TabLayout />);
    expect(screen.getByText('MC')).toBeTruthy();
    mockGetMyProfile.mockResolvedValue({ ok: true, data: { id: mockUserId, displayName: 'Maya Chen', username: 'maya', avatarUrl: 'avatars/new-photo.jpg' } });
    await act(async () => mockProfileChanged?.());
    expect(screen.getByTestId('passport-menu-avatar').props.source).toMatchObject({ uri: 'avatars/new-photo.jpg' });
  });

  it('withholds the old account photo and ignores a late profile response after account switching', async () => {
    let finishOld: (value: unknown) => void = () => {};
    mockGetMyProfile.mockReturnValueOnce(new Promise(resolve => { finishOld = resolve; }));
    const view = await render(<TabLayout />);
    mockUserId = 'viewer-b';
    mockGetMyProfile.mockResolvedValue({ ok: true, data: { id: mockUserId, displayName: 'Sam Lee', username: 'sam', avatarUrl: null } });
    await view.rerender(<TabLayout />);
    await act(async () => finishOld({ ok: true, data: { id: 'viewer-a', displayName: 'Maya Chen', username: 'maya', avatarUrl: 'avatars/maya.jpg' } }));
    expect(screen.getByText('SL')).toBeTruthy();
    expect(screen.queryByText('MC')).toBeNull();
    expect(screen.getByTestId('passport-menu-avatar').props.source).toBeUndefined();
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])(
    'keeps Wall out of the primary navigation on desktop=%s with wall_enabled=%s',
    async (desktop, enabled) => {
      mockDesktop = desktop;
      mockWallFlagOn = enabled;
      await render(<TabLayout />);
      expect(screen.queryByLabelText('Wall')).toBeNull();
      expect(screen.queryByText('Wall')).toBeNull();
      expect(mockWallRoute).toHaveBeenCalledWith({ href: null, title: 'Wall' });
    },
  );

  it('keeps the five always-on tabs in both states', async () => {
    mockWallFlagOn = true;
    await render(<TabLayout />);
    for (const label of ['Pulse', 'Discovery', 'Roam', 'Buddies', 'Passport']) {
      expect(screen.queryByText(label)).not.toBeNull();
    }
  });

  it.each([true, false])('opens RAB from the main navigation on desktop=%s', async desktop => {
    mockDesktop = desktop;
    await render(<TabLayout />);
    expect(screen.queryByLabelText('Trips')).toBeNull();
    expect(screen.queryByLabelText('Events')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Buddies'));
    expect(router.push).toHaveBeenCalledWith('/(tabs)/rab');
  });

  it('keeps five narrow-screen labels in bounded slots with full accessibility names, grown only as far as they fit', async () => {
    mockWallFlagOn = true; mockDimensions = { ...mockDimensions, width: 320 };
    await render(<TabLayout />);
    for (const label of ['Pulse', 'Discovery', 'Roam', 'Buddies', 'Passport']) {
      const button = screen.getByLabelText(label);
      expect(StyleSheet.flatten(button.props.style)).toMatchObject({ minHeight: 44, minWidth: 0 });
      expect(screen.getByText(label).props).toMatchObject({ numberOfLines: 1, ellipsizeMode: 'tail', maxFontSizeMultiplier: 1.23 }); // 55.2 for a name of 44.7
    }
    expect(StyleSheet.flatten(screen.getByText('Discovery').props.style)).toMatchObject({ fontSize: 9, width: '100%', textAlign: 'center' });
    expect(StyleSheet.flatten(screen.getByTestId('floating-tab-pill').props.style).height).toBe(64);
  });

  it('grows the scaled label line, pill and both scroll clearances together', async () => {
    mockWallFlagOn = true; mockDimensions = { ...mockDimensions, width: 320, fontScale: 2 };
    await render(<><TabLayout /><Clearance /></>);
    const height = StyleSheet.flatten(screen.getByTestId('floating-tab-pill').props.style).height;
    expect(height).toBe(64 + 5); // a line of 13, grown to 1.35 at most
    const clearance = screen.getByTestId('tab-scroll-clearance');
    expect(StyleSheet.flatten(clearance.props.style).paddingBottom).toBe(height + 32);
    expect(StyleSheet.flatten(screen.getByTestId('nav-bar-filler').props.style).height).toBe(height + 32);
    expect(screen.getByLabelText('Discovery')).toBeTruthy();
  });

  it.each([
    ['/', 'Pulse'], ['/(tabs)/', 'Pulse'], ['/passport', 'Passport'],
    ['/(tabs)/passport/', 'Passport'], ['/passport/edit', 'Passport'], ['/discovery/', 'Discovery'],
    ['/rab', 'Buddies'], ['/trips', 'Pulse'], ['/events', 'Pulse'],
  ])('selects only the correct tab for pathname %s', async (pathname, selected) => {
    mockWallFlagOn = true; mockPathname = pathname;
    await render(<TabLayout />);
    for (const label of ['Pulse', 'Discovery', 'Roam', 'Buddies', 'Passport']) {
      expect(screen.getByLabelText(label).props.accessibilityState.selected).toBe(label === selected);
    }
  });

  it('does not confuse a similarly prefixed route with a tab', async () => {
    mockWallFlagOn = true; mockPathname = '/passportx';
    await render(<TabLayout />);
    expect(screen.getByLabelText('Passport').props.accessibilityState.selected).toBe(false);
    expect(screen.getByLabelText('Pulse').props.accessibilityState.selected).toBe(false);
  });

  it('uses the same ungrouped-path selection for the desktop sidebar', async () => {
    mockWallFlagOn = true; mockDesktop = true; mockPathname = '/passport/edit/';
    await render(<TabLayout />);
    expect(screen.getByLabelText('Passport').props.accessibilityState.selected).toBe(true);
    expect(screen.getByLabelText('Pulse').props.accessibilityState.selected).toBe(false);
    expect(screen.getByLabelText('Discovery').props.accessibilityState.selected).toBe(false);
  });

  it.each<[string, number, string | null]>([
    ['/passport', -100, null], ['/passport', 100, '/(tabs)/rab'],
    ['/discovery', -100, '/(tabs)/media'], ['/discovery', 100, '/(tabs)/'],
    ['/', -100, '/(tabs)/discovery'], ['/', 100, null],
    ['/(tabs)/passport/edit/', 100, '/(tabs)/rab'], ['/passportx', -100, null], ['/media', 100, null],
  ])('swipes from %s by %s using the real current tab and retains end bounds', async (pathname, translationX, destination) => {
    mockPathname = pathname;
    await render(<TabLayout />);
    expect(mockSwipe).toBeDefined();
    await act(async () => { mockSwipe?.({ translationX, translationY: 0, velocityX: 400 }); });
    if (destination) expect(router.replace).toHaveBeenCalledWith(destination);
    else expect(router.replace).not.toHaveBeenCalled();
  });

  it.each(['/', '/trips', '/(tabs)/trips/'])('warms Discovery when the real adjacent path is %s', async pathname => {
    jest.useFakeTimers(); mockPathname = pathname; mockCity = 'Cebu';
    await render(<TabLayout />);
    await act(async () => { jest.advanceTimersByTime(300); });
    expect(mockPrefetchCounts).toHaveBeenCalledWith('Cebu', 10);
    expect(mockPrefetchPlaces).toHaveBeenCalledWith('Cebu', 'for_you', { radiusKm: 25, openNow: false, minRating: null });
  });

  it('does not warm Discovery from an unrelated similarly prefixed route', async () => {
    jest.useFakeTimers(); mockPathname = '/tripsx'; mockCity = 'Cebu';
    await render(<TabLayout />);
    await act(async () => { jest.advanceTimersByTime(300); });
    expect(mockPrefetchCounts).not.toHaveBeenCalled();
    expect(mockPrefetchPlaces).not.toHaveBeenCalled();
  });
});
