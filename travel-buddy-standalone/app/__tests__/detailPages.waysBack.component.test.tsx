/**
 * A trip, a meetup, a route, a layover and a destination can be left while they load: nobody has to wait for a server
 * that does not answer. No read of these pages ever answers here.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('expo-router', () => {
  const { Pressable, Text } = jest.requireActual('react-native');
  const router = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true };
  return {
    ...jest.requireActual('expo-router'),
    router, useRouter: () => router,
    // What the library's header draws for a page that lies on another one.
    Stack: { Screen: ({ options }: { options: { title?: string; headerShown?: boolean } }) => options?.headerShown
      ? <><Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} /><Text>{options.title}</Text></>
      : null },
    useLocalSearchParams: () => ({ id: '11111111-1111-4111-8111-111111111111', city: 'hue%7C' }),
    useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
  };
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../src/services/apiToken.ts'), freshToken: async () => 'synthetic' }));
jest.mock('../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../src/context/SessionContext'),
  useSession: () => ({ userId: 'me', isAuthed: true, configured: true, loading: false }),
}));
jest.mock('../../src/context/LocationContext', () => ({
  ...jest.requireActual('../../src/context/LocationContext'),
  useLocationContext: () => ({ locationState: { permissionStatus: 'granted' }, resolvedLocation: { place: null, coords: null }, requestLocation: jest.fn() }),
}));
// NOTE: intentionally exhaustive — these reads go through the Supabase client, not through `fetch`.
jest.mock('../../src/hooks/usePassport', () => ({
  usePassport: () => ({ memories: [], stamps: [], postcards: [], loading: true, sectionLoading: { memories: true, stamps: true, postcards: true },
    memoriesUnreadable: false, postcardsUnreadable: false, stampsError: null, reload: jest.fn() }),
  isProfileStaleSince: () => false, markProfileStale: jest.fn(),
}));
jest.mock('../../src/services/meetups', () => ({
  ...jest.requireActual('../../src/services/meetups'), getMeetup: () => new Promise(() => {}),
}));
jest.mock('../../src/hooks/useBackend', () => ({
  ...jest.requireActual('../../src/hooks/useBackend'),
  useTrip: () => ({ data: null, loading: true, error: null, live: true, reload: jest.fn(), privateTrip: null }),
}));
// NOTE: intentionally exhaustive — the maps need native modules.
jest.mock('../../src/components/RouteMinimapView', () => ({ RouteMinimapView: () => null }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../../src/components/RouteFullMapModal', () => ({ RouteFullMapModal: () => null }));

import { router } from 'expo-router';
import Destination from '../destinations/[city]';
import Layover from '../layover/[id]';
import Meetup from '../meetup/[id]';
import RouteScreen from '../route/[id]';
import Trip from '../trip/[id]';

const realFetch = globalThis.fetch;
beforeEach(() => {
  jest.useFakeTimers();
  globalThis.fetch = jest.fn(() => new Promise<never>(() => {}));
  (router.back as jest.Mock).mockClear();
});
afterEach(() => { jest.useRealTimers(); globalThis.fetch = realFetch; });

it.each<[name: string, Page: React.ComponentType, back: string, title: string | null]>([
  ['trip', Trip, 'Back', null],
  ['meetup', Meetup, 'Back', 'Meetup'],
  ['route', RouteScreen, 'Back', 'Route'],
  ['destination', Destination, 'Back', 'Destination'],
  ['layover', Layover, 'Go back', 'Loading your layover…'],
])('%s', async (_name, Page, back, title) => {
  await render(<Page />);
  await act(async () => { await jest.advanceTimersByTimeAsync(1_000); });
  if (title) expect(screen.getByText(title)).toBeTruthy();
  await fireEvent.press(back === 'Back' ? screen.getByRole('button', { name: 'Back' }) : screen.getByText(back));
  expect(router.back).toHaveBeenCalledTimes(1);
});
