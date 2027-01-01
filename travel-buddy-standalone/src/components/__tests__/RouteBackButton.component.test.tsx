import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { Platform, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import PlaceLayout from '../../../app/place/_layout.tsx';
import World from '../../../app/media-world/index.tsx';
import Search from '../../../app/media-search/index.tsx';
import Contribute from '../../../app/media-contribute/index.tsx';
import MediaMap from '../../../app/media-map/index.tsx';
import Timeline from '../../../app/media-timeline/index.tsx';
import Activity from '../../../app/roam/activity.tsx';
import Communities from '../../../app/roam/communities.tsx';
import { RouteBackButton, backWhenAlone, mediaReturnHeader } from '../ui/RouteBackButton.tsx';

jest.mock('expo-router', () => {
  const header = (options: { headerShown?: boolean; headerLeft?: () => React.ReactNode }) =>
    options.headerShown === false ? null : options.headerLeft?.() ?? null;
  return {
    ...jest.requireActual('expo-router'),
    router: { ...jest.requireActual('expo-router').router, canGoBack: jest.fn(), back: jest.fn(), replace: jest.fn() },
    useLocalSearchParams: () => ({}),
    useFocusEffect: () => {},
    Stack: Object.assign(({ screenOptions }: any) => header(screenOptions), {
      Screen: ({ options }: any) => options.headerShown ? header(options) : null,
    }),
  };
});
// These screens test navigation without native media, location, or network access.
jest.mock('../../hooks/useActiveLocation.ts', () => ({ ...jest.requireActual('../../hooks/useActiveLocation.ts'), useActiveLocation: () => ({ locationState: { ok: false } }) }));
jest.mock('../../hooks/useMediaPicker.ts', () => ({ ...jest.requireActual('../../hooks/useMediaPicker.ts'), useMediaPicker: () => ({ pickMedia: jest.fn() }) }));
let mockEnabled = false;
jest.mock('../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../context/SessionContext.tsx'), useSession: () => ({ userId: mockEnabled ? "user" : null }) }));
jest.mock('../../context/FeatureFlagsContext.tsx', () => ({ ...jest.requireActual('../../context/FeatureFlagsContext.tsx'), useFeatureFlags: () => ({ isEnabled: () => mockEnabled }) }));
jest.mock('../../services/ownedApiRequest.ts', () => ({ ...jest.requireActual('../../services/ownedApiRequest.ts'), fetchOwnedApi: jest.fn() }));
jest.mock('../../features/sharedMoments/RoamOutingsPanel.tsx', () => ({ ...jest.requireActual('../../features/sharedMoments/RoamOutingsPanel.tsx'), Button: () => null }));
jest.mock('../../features/media/screens/MediaWorldShell.tsx', () => ({ ...jest.requireActual('../../features/media/screens/MediaWorldShell.tsx'),
  MediaWorldShell: ({ headerAccessory }: { headerAccessory: React.ReactNode }) => headerAccessory,
}));
jest.mock('../../features/media/screens/MediaSearchScreen.tsx', () => ({ ...jest.requireActual('../../features/media/screens/MediaSearchScreen.tsx'), MediaSearchScreen: () => null }));
jest.mock('../../features/media/screens/MediaContributionScreen.tsx', () => ({ ...jest.requireActual('../../features/media/screens/MediaContributionScreen.tsx'), MediaContributionScreen: () => null }));
jest.mock('../../features/media/screens/MediaMapScreen.tsx', () => ({ ...jest.requireActual('../../features/media/screens/MediaMapScreen.tsx'), MediaMapScreen: () => null }));
jest.mock('../../features/media/screens/MediaTimelineScreen.tsx', () => ({ ...jest.requireActual('../../features/media/screens/MediaTimelineScreen.tsx'), MediaTimelineScreen: () => null }));
jest.mock('../../features/media/components/LensStateView.tsx', () => ({ ...jest.requireActual('../../features/media/components/LensStateView.tsx'), LensStateView: () => null }));

for (const [name, Route, fallback] of [
  ['Place', PlaceLayout, '/(tabs)/discovery'],
  ['Media world', World, '/(tabs)/media'],
  ['Media search', Search, '/(tabs)/media'],
  ['Contribution without a place', Contribute, '/(tabs)/media'],
  ['Media map', MediaMap, '/(tabs)/media'],
  ['Media timeline', Timeline, '/(tabs)/media'],
  ['Activity', Activity, '/(tabs)/media'],
  ['Communities', Communities, '/(tabs)/media'],
] as const) {
  it(name + ' returns to its caller or replaces a cold entry with a tab', async () => {
    jest.clearAllMocks();
    (router.canGoBack as jest.Mock).mockReturnValueOnce(true).mockReturnValueOnce(false);
    await render(<Route />);
    const back = screen.getByRole('button', { name: 'Back' });
    await fireEvent.press(back);
    expect(router.back).toHaveBeenCalledTimes(1);
    expect(router.replace).not.toHaveBeenCalled();
    await fireEvent.press(back);
    expect(router.replace).toHaveBeenCalledWith(fallback);
    expect(router.back).toHaveBeenCalledTimes(1);
  });
}

for (const Route of [Activity, Communities]) {
  it(Route.name + ' keeps its header when signed in and enabled', async () => {
    mockEnabled = true;
    try {
      await render(<Route />);
      expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy();
      expect(screen.queryByText(/unavailable/)).toBeNull();
    } finally { mockEnabled = false; }
  });
}

it('a system header gets a Back of ours only when it draws none itself', async () => {
  const left = backWhenAlone('/(tabs)/trips'), shown = async (canGoBack: boolean) => {
    const view = await render(<>{left({ canGoBack })}</>), found = screen.queryByRole('button', { name: 'Back' });
    if (found && !canGoBack) await fireEvent.press(found);
    await view.unmount();
    return !!found;
  };
  jest.clearAllMocks();
  (router.canGoBack as jest.Mock).mockReturnValue(false);
  expect([await shown(true), await shown(false)]).toEqual([false, true]);
  expect(router.replace).toHaveBeenCalledWith('/(tabs)/trips');
  const os = jest.replaceProperty(Platform, 'OS', 'web');
  try { expect(await shown(true)).toBe(true); } finally { os.restore(); }
});

it('in the title bar of a browser it is the round button of every other page, and leads where it led', async () => {
  const os = jest.replaceProperty(Platform, 'OS', 'web');
  try {
    jest.clearAllMocks();
    (router.canGoBack as jest.Mock).mockReturnValueOnce(true).mockReturnValueOnce(false);
    await render(mediaReturnHeader('Roam activity').headerLeft());
    const back = screen.getByRole('button', { name: 'Back' }), { width, height, borderRadius } = StyleSheet.flatten(back.props.style);
    expect([width, height, borderRadius]).toEqual([44, 44, 22]);
    expect(screen.queryByText('Back')).toBeNull();
    await fireEvent.press(back);
    expect(router.back).toHaveBeenCalledTimes(1);
    await fireEvent.press(back);
    expect(router.replace).toHaveBeenCalledWith('/(tabs)/media');
  } finally { os.restore(); }
});

it('in the phone\'s title bar it fits the capsule iOS draws, and can still be hit on 44 points', async () => {
  const drawn = async (button: React.ReactElement) => {
    const view = await render(button), { style, hitSlop } = screen.getByRole('button', { name: 'Back' }).props;
    const { minHeight, backgroundColor } = StyleSheet.flatten(style); await view.unmount();
    return { minHeight, backgroundColor, hit: minHeight + 2 * (hitSlop ?? 0) };
  };
  const headers = [mediaReturnHeader('Map').headerLeft(), backWhenAlone('/(tabs)/trips')({})!];
  for (const header of headers) expect(await drawn(header)).toEqual({ minHeight: 36, backgroundColor: undefined, hit: 44 });
  expect((await drawn(<RouteBackButton fallback="/" />)).minHeight).toBe(44);
});
