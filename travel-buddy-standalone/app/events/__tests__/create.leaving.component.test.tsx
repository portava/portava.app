/**
 * Create Event → a swipe back and Android's back button ask what the header arrow asks.
 *
 * Otherwise they leave at once, and what was typed is lost. The real screen in the library's real native stack; only
 * `fetch`, the session, the media picker and the upload transport are faked.
 */
import { swipeBack } from '../../../src/components/__tests__/iphoneSwipeBack.ts';
import React from 'react';
import { Alert, Text } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import CreateEventScreen from '../create/index.tsx';

const mockNav = createNavigationContainerRef<any>();
let mockParams: Record<string, string> = {};
// NOTE: intentionally exhaustive — the screen reads only these three.
jest.mock('expo-router', () => ({
  router: {
    push: jest.fn(),
    canGoBack: () => mockNav.canGoBack(),
    back: () => mockNav.goBack(),
    replace: () => mockNav.dispatch(jest.requireActual('@react-navigation/native').StackActions.replace('event')),
  },
  useLocalSearchParams: () => mockParams,
  usePathname: () => '/events/create',
}));
jest.mock('../../../src/context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../../src/context/SessionContext.tsx'),
  useSession: () => ({ configured: true, loading: false, isAuthed: true, userId: 'owner-a' }),
}));
// NOTE: intentionally exhaustive — requireActual would construct the real
// Supabase client, whose auto-refresh timer outlives the test environment.
jest.mock('../../../src/lib/supabase', () => {
  const session = { access_token: `header.${btoa(JSON.stringify({ sub: 'owner-a' }))}.signature`, expires_at: Math.floor(Date.now() / 1000) + 3600 };
  return {
    isSupabaseConfigured: true,
    authedClient: () => null,
    supabase: { auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: jest.fn() } } }),
      getSession: async () => ({ data: { session } }),
      refreshSession: async () => ({ data: { session } }),
    } },
  };
});
// NOTE: intentionally exhaustive — the provider fetches /api/feature-flags; the screen reads only isEnabled.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: () => false, isLivePlacesEnabled: () => false, loading: false }),
}));
// NOTE: intentionally exhaustive — the cover picker needs expo-image-picker's native module.
jest.mock('../../../src/hooks/useMediaPicker.ts', () => ({ useMediaPicker: () => ({ pickMedia: jest.fn() }) }));
jest.mock('../../../src/services/media', () => ({ ...jest.requireActual('../../../src/services/media'), uploadMedia: jest.fn() }));

const DRAFT = {
  id: 'd1', title: 'Rooftop drinks', description: 'Bring a jacket', category: 'Nightlife', vibe: 'party',
  startsAt: '2030-06-07T20:00:00.000Z', locationName: 'Rooftop Bar', locationLat: 16.07, locationLng: 108.22,
  timezone: 'Asia/Ho_Chi_Minh', city: 'Da Nang', country: 'Vietnam', maxAttendees: 10, rsvpOptions: ['going'],
  visibility: 'public', chatEnabled: true, waitlistEnabled: true, priceType: 'free', updatedAt: '2030-06-01T00:00:00.000Z',
};
const TITLE = 'e.g. Sunset hike at Mount Batang';
const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

const Stack = createNativeStackNavigator<any>();
const alert = jest.spyOn(Alert, 'alert');
const page = () => mockNav.getCurrentRoute()?.name;
const answer = (text: string) => act(async () => {
  alert.mock.calls.at(-1)![2]!.find(button => button.text === text)!.onPress?.();
});
const type = (value: string) => fireEvent.changeText(screen.getByPlaceholderText(TITLE), value);

/** Answers a publication. Until it is called, publishing goes on. */
let published: () => void;
const originalFetch = global.fetch;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;

async function open(params: Record<string, string> = {}) {
  mockParams = params;
  await render(
    <NavigationContainer ref={mockNav}>
      <Stack.Navigator>
        <Stack.Screen name="tabs">{() => <Text>Home</Text>}</Stack.Screen>
        <Stack.Screen name="create" component={CreateEventScreen} />
        <Stack.Screen name="event">{() => <Text>The event</Text>}</Stack.Screen>
      </Stack.Navigator>
    </NavigationContainer>,
  );
  await act(async () => { mockNav.navigate('create'); });
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  setDiscoveryViewerFromSession('owner-a');
  alert.mockReset();
  const publication = new Promise<void>(resolve => { published = resolve; });
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url, 'http://api.test');
    if (pathname.endsWith('/publish')) { await publication; return reply({ id: 'ev-1' }); }
    if (pathname === '/api/events/drafts/d1') return reply(init?.method === 'PATCH' ? { id: 'd1' } : DRAFT);
    if (pathname === '/api/events/drafts') return reply({ id: 'new-draft' });
    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
  }) as unknown as typeof fetch;
});
afterEach(() => {
  setDiscoveryViewerFromSession(null);
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

it('lets an empty form go at once', async () => {
  await open();
  expect(await swipeBack('create')).toBe(false);
  expect(page()).toBe('tabs');
  expect(alert).not.toHaveBeenCalled();
});

it('asks before a swipe takes a started form away', async () => {
  await open();
  await type('Rooftop drinks');
  expect(await swipeBack('create')).toBe(true);
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Discard changes?']);
  await answer('Cancel');
  expect(page()).toBe('create');
  expect(screen.getByPlaceholderText(TITLE).props.value).toBe('Rooftop drinks');
  expect(await swipeBack('create')).toBe(true);
  await answer('Discard');
  expect(page()).toBe('tabs');
  expect(alert).toHaveBeenCalledTimes(2);
});

it('asks also when the title of a saved draft was cleared again', async () => {
  await open();
  await type('Rooftop drinks');
  await fireEvent.press(screen.getByText('Next'));
  await fireEvent.press(screen.getByText('Back'));
  await type('');
  expect(await swipeBack('create')).toBe(true);
  expect(alert.mock.calls[0][1]).toContain('The saved draft will remain in your drafts.');
});

it('asks once when the arrow is pressed', async () => {
  await open();
  await type('Rooftop drinks');
  await fireEvent.press(screen.getByRole('button', { name: 'Leave event creation' }));
  await answer('Discard');
  expect(page()).toBe('tabs');
  expect(alert).toHaveBeenCalledTimes(1);
});

it('goes back after "Save draft" without a question', async () => {
  await open();
  await type('Rooftop drinks');
  await fireEvent.press(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(alert).toHaveBeenCalled());
  await answer('OK');
  expect(page()).toBe('tabs');
  expect(alert.mock.calls.map(([title]) => title)).toEqual(['Draft saved']);
});

it('stays while the event is published, and then opens it without a question', async () => {
  await open({ draftId: 'd1' });
  await act(async () => { void fireEvent.press(screen.getByText('Publish event')); });
  expect(await swipeBack('create')).toBe(true);
  expect(page()).toBe('create');
  await act(async () => { published(); });
  await waitFor(() => expect(page()).toBe('event'));
  expect(alert).not.toHaveBeenCalled();
});
