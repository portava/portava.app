/** Navigation and inset contracts for the bounded Pulse overview. */
import React from 'react';
import { router } from 'expo-router';
import { render, fireEvent } from '@testing-library/react-native';

// ── Safe-area ─────────────────────────────────────────────────────────────────
// bottom: 34 (iPhone 14 home indicator) so useBottomInset() === 96 + 34 = 130.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: any) => children,
}));

// ── expo-router ───────────────────────────────────────────────────────────────
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({}),
  useFocusEffect: (cb: () => (() => void) | void) => {
    const React = require('react');
    React.useEffect(() => {
      const cleanup = cb();
      return typeof cleanup === 'function' ? cleanup : undefined;
    }, []);
  },
}));

// ── Nav-bar collapse ──────────────────────────────────────────────────────────
// Standalone index.tsx does NOT import useNavBarScrollHandler, but useBottomInset
// (which index.tsx DOES use) imports NAV_BAR_FILLER_HEIGHT from this module. Pin
// it to 96 so useBottomInset() resolves deterministically.
const mockCollapse = jest.fn();
const mockClock = jest.fn();
// NOTE: intentional stub — the colour of the phone's clock is all that is asked of it here.
jest.mock('../../../src/components/ui/FrontStatusBar', () => ({
  FrontStatusBar: ({ style }: { style: string }) => { mockClock(style); return null; },
}));
// NOTE: intentional stub — NAV_BAR_FILLER_HEIGHT feeds useBottomInset.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => mockCollapse,
  NavBarFiller: () => null,
  NAV_BAR_FILLER_HEIGHT: 96,
}));

// ── Location ──────────────────────────────────────────────────────────────────
const mockOpenCityPicker = jest.fn();
// NOTE: intentional stub — a place nobody has chosen yet.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    resolvedLocation: null,
    locationState: {
      ok: false,
      permissionStatus: 'undetermined',
      place: { city: null },
      coords: null,
    },
    showCityPicker: false,
    openCityPicker: mockOpenCityPicker,
    closeCityPicker: jest.fn(),
    isLoading: false,
    setSessionLocation: jest.fn(),
    clearSessionLocation: jest.fn(),
  }),
}));

// ── Hooks ─────────────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useCityPulse', () => ({
  useCityPulse: () => ({
    buckets: { fitsAvailability: [], openNearby: [], buddies: [] },
    status: 'not_set',
  }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/usePulseFeed', () => ({
  usePulseFeed: () => ({
    items: [],
    placeCards: [],
    loading: false,
    loadingMore: false,
    hasMore: false,
    error: null,
    reload: jest.fn(),
    loadMore: jest.fn(),
    markDeleted: jest.fn(),
    sessionId: null,
  }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/usePosts', () => ({
  useFollowingFeed: () => ({
    data: [],
    loading: false,
    loadingMore: false,
    error: null,
    reload: jest.fn(),
    loadMore: jest.fn(),
    markDeleted: jest.fn(),
  }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useLivePulse', () => ({
  useLivePulse: () => ({ events: [], loading: false, refresh: jest.fn() }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  useRentABuddyFlag: () => ({ enabled: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useCircleFlag', () => ({
  useCircleFlag: () => ({ enabled: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useRankOutcome', () => ({
  fireRankOutcome: jest.fn(),
}));

// ── Services / libs ───────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/intelligence', () => ({
  fetchPreferences: jest.fn().mockResolvedValue({ ok: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/commentCountStore', () => ({
  getCommentCountSnapshot: jest.fn().mockReturnValue([]),
  subscribeCommentCount: jest.fn().mockReturnValue(() => {}),
}));

// ── Components ────────────────────────────────────────────────────────────────
// NOTE: intentional stub — not under test here.
jest.mock('@/components/ScreenErrorBoundary', () => ({
  ScreenErrorBoundary: ({ children }: any) => children,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PulseHeader', () => ({
  PulseHeader: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PulseFits', () => ({
  FitsCard: () => null,
  FlexibleStrip: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PulseFeedCard', () => ({
  PulseFeedCard: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PulseCreate', () => ({
  PulseFilterSheet: () => null,
  UnifiedPostComposer: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ui', () => ({
  Chip: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/primitives', () => ({
  TravelEmptyState: () => null,
}));


// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ManualCityPicker', () => ({
  ManualCityPicker: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({
  LayoverModeSheet: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/layover/ActiveLayoverPill', () => ({
  ActiveLayoverPill: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PeopleYouMayKnow', () => ({
  PeopleYouMayKnow: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/CircleCompassSuggestions', () => ({
  CircleCompassSuggestions: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/LivePulseRail', () => ({
  LivePulseRail: () => null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/LocationPermissionPrompt', () => ({
  LocationPermissionPrompt: () => null,
}));


import Pulse from '../index.tsx';

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Flatten a RN style prop (array or object) into a single plain object. */
function flattenStyle(style: any): Record<string, any> {
  if (!style) return {};
  return Array.isArray(style)
    ? Object.assign({}, ...style.map((s: any) => (s && typeof s === 'object' ? s : {})))
    : style;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Pulse screen — nav-bar clearance architecture (standalone)', () => {
  it('opens the destination picker and messages from the overview', async () => {
    const view = await render(<Pulse />);
    await fireEvent.press(view.getByLabelText('Choose a city to see local events'));
    expect(mockOpenCityPicker).toHaveBeenCalledTimes(1);
    await fireEvent.press(view.getByLabelText('Messages'));
    expect(router.push).toHaveBeenCalledWith('/(tabs)/messages');
  });

  it('lets the overview scroll without collapsing the navigation bar', async () => {
    const screen = await render(<Pulse />);
    await fireEvent.scroll(screen.getByTestId('pulse-overview'), { nativeEvent: { contentOffset: { x: 0, y: 900 } } });
    expect(mockCollapse).not.toHaveBeenCalled();
  });

  it('turns the clock of the phone dark once the photograph has gone, and light again on it', async () => {
    const screen = await render(<Pulse />);
    const scrollTo = (y: number) => fireEvent.scroll(screen.getByTestId('pulse-overview'), { nativeEvent: { contentOffset: { x: 0, y } } });
    await fireEvent(screen.getByTestId('pulse-hero-size'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 375, height: 600 } } });
    expect(mockClock).toHaveBeenLastCalledWith('light');
    await scrollTo(540);
    expect(mockClock).toHaveBeenLastCalledWith('light');
    await scrollTo(570); // the clock is 44 high
    expect(mockClock).toHaveBeenLastCalledWith('dark');
    await scrollTo(0);
    expect(mockClock).toHaveBeenLastCalledWith('light');
  });

  it('clears the tab bar and the device bottom inset', async () => {
    const screen = await render(<Pulse />);
    const style = flattenStyle(screen.getByTestId('pulse-overview').props.contentContainerStyle);
    expect(style.paddingBottom).toBeGreaterThanOrEqual(130);
  });
});
