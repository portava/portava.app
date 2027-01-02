/**
 * Compass preferences: what a tap sends, and what the page shows when it is opened again.
 *
 * The pretend server puts a change together as compass/CompassPreferencesStore.ts does: a switch and a
 * list entry go into what is stored. So a page that sent too much or too little shows it after the reload.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import CompassPreferences from '../compass-preferences.tsx';
import { hideChoice, _resetHiddenChoices, isHiddenCard, useHiddenChoices } from '../../src/services/hiddenChoices.ts';
import { setDiscoveryViewerFromSession } from '../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../src/services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: intentionally exhaustive; the viewer and the SDK stub below share one identity.
jest.mock('../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'mira', configured: true, isAuthed: true }) }));
// NOTE: intentionally exhaustive; real observer, fake SDK transport.
jest.mock('../../src/lib/supabase', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners,
    getSession: async () => ({ data: { session: { user: { id: 'mira' } } } }),
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: intentionally exhaustive; a synthetic token.
jest.mock('../../src/services/apiToken.ts', () => ({
  freshToken: async () => require('../../src/services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken('mira', 'first'),
}));
// NOTE: intentionally exhaustive; the Rent a Buddy section has its own suite.
jest.mock('../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: false, loading: false }) }));
// NOTE: intentionally exhaustive; the tab bar's animated context is not under test.
jest.mock('../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => undefined }));
// NOTE: intentionally exhaustive; inset hooks have no native side under jest.
jest.mock('../../src/hooks/useBottomInset', () => ({ PlainBottomFiller: () => null }));
// NOTE: intentionally exhaustive; the nudges panel is not under test.
jest.mock('../../src/features/live/SenseNudgesPanel', () => ({ SenseNudgesPanel: () => null }));
// NOTE: intentionally exhaustive; no SafeAreaProvider is mounted.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
let mockFocus: Array<() => void> = [];
// NOTE: intentionally exhaustive; focus is given by the test.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (effect: () => void) => { const R = require('react'); R.useEffect(() => { mockFocus.push(effect); effect(); }, [effect]); },
}));

type Row = Record<string, any>;
let stored: Row, sent: Row[], refuse: boolean, echo: boolean; // echo: the answer holds only what was sent, as after a failed read-back
let sense: { presenceLevel: string; categories: Row }, sentSense: Row[], slow: Promise<void>;
const originalFetch = global.fetch, origin = process.env.EXPO_PUBLIC_API_BASE_URL;

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  stored = {
    interests: ['food'], travel_styles: ['solo', 'surfer'], hidden_categories: ['beach'], muted_hashtags: ['sale'], exclude_budget_styles: [], avoid_styles: [],
    preferred_languages: [], safety_preference: 'standard', location_privacy_mode: 'city_only', delayed_post_default: false,
    verified_users_only: true, public_meetups_only: false, boost_visibility_enabled: false,
    notification_preferences: { event_match: false }, visibility_sub_controls: { recommend_crew: false },
  };
  sense = { presenceLevel: 'active', categories: {} }; sentSense = []; slow = Promise.resolve();
  sent = []; refuse = false; echo = false; mockFocus = [];
  setDiscoveryViewerFromSession('mira');
  seedObservedOwnerSession('mira', 'first');
  _resetHiddenChoices();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  global.fetch = jest.fn(async (url: string, init: { method?: string; body?: string }) => {
    const path = new URL(url).pathname, mine = path.endsWith('/me/preferences');
    if (mine && init.method === 'PATCH') {
      const { list_changes: lists = {}, ...patch } = JSON.parse(init.body!) as Row;
      sent.push(JSON.parse(init.body!));
      if (!refuse) {
        for (const [key, value] of Object.entries(patch)) stored[key] = value && typeof value === 'object' && !Array.isArray(value) ? { ...stored[key], ...value } : value;
        for (const [key, { add = [], remove = [] }] of Object.entries(lists as Record<string, { add?: string[]; remove?: string[] }>)) {
          stored[key] = [...stored[key].filter((one: string) => !remove.includes(one) && !add.includes(one)), ...add];
        }
      }
    }
    if (path.endsWith('/sense/settings')) {
      if (init?.method === 'PUT') { const patch = JSON.parse(init.body!); sentSense.push(patch); await slow; if (!refuse) Object.assign(sense.categories, patch.categories); }
      return { ok: !(refuse && init?.method === 'PUT'), status: 200, json: async () => ({ compassEnabled: true, settings: structuredClone(sense) }) } as unknown as Response;
    }
    const ok = mine && !(refuse && init.method === 'PATCH');
    return { ok, status: ok ? 200 : 503, url, redirected: false, headers: new Headers(), json: async () => ({ preferences: echo && init.method === 'PATCH' ? { ...sent.at(-1), list_changes: undefined } : structuredClone(stored) }) } as unknown as Response;
  }) as unknown as typeof fetch;
});
afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = originalFetch;
  if (origin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = origin;
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

const open = async () => { const view = await render(<CompassPreferences />); await screen.findByRole('button', { name: 'food' }); return view; };
const isPicked = (name: string) => screen.queryByRole('button', { name })?.props.accessibilityState?.selected as boolean | undefined;
const isOn = (name: string) => screen.queryByRole('switch', { name })?.props.value as boolean | undefined;
const tap = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const turn = (name: string, on: boolean) => fireEvent(screen.getByRole('switch', { name }), 'valueChange', on);
/** Leaves the page and opens it again. */
const again = async (view: Awaited<ReturnType<typeof open>>) => { await view.unmount(); return open(); };

it.each([
  ['an interest', 'art', { interests: { add: ['art'] } }, true],
  ['a travel style', 'couple', { travel_styles: { add: ['couple'] } }, true],
  ['a style from the profile that is no chip of the page', 'surfer', { travel_styles: { remove: ['surfer'] } }, undefined],
  ['a budget style', 'luxury', { exclude_budget_styles: { add: ['luxury'] } }, true],
  ['no alcohol', 'No alcohol', { avoid_styles: { add: ['alcohol'] } }, true],
  ['no clubs', 'No clubs', { avoid_styles: { add: ['clubs'] } }, true],
  ['a language', 'Deutsch', { preferred_languages: { add: ['de'] } }, true],
])('%s: sends the one entry, and shows it after a reload', async (_what, name, lists, after) => {
  stored.interests = ['food'];
  const view = await open();
  // "luxury" is an interest as well: the budget chip is the later one.
  const chips = screen.getAllByRole('button', { name });
  await fireEvent.press(chips[chips.length - 1]!);
  await waitFor(() => expect(sent).toEqual([{ list_changes: lists }]));
  await again(view);
  const shown = screen.queryAllByRole('button', { name });
  expect(shown[shown.length - 1]?.props.accessibilityState?.selected).toBe(after);
});

it('the other switches and entries stay on the screen when the answer holds only the change', async () => {
  echo = true;
  await open();
  await turn('New personalized recommendations', false);
  await waitFor(() => expect(sent).toHaveLength(1));
  await tap('couple');
  await waitFor(() => expect(sent).toHaveLength(2));
  expect([isOn('New personalized recommendations'), isOn('Events that match your interests')]).toEqual([false, false]);
  expect([isPicked('couple'), isPicked('solo'), isPicked('surfer')]).toEqual([true, true, true]);
});

it('offers no budget style "any", which left out nothing', async () => {
  await open();
  expect(screen.queryByRole('button', { name: 'any' })).toBeNull();
});

it.each([
  ['Verified people only', false, { verified_users_only: false }],
  ['Public meetups only', true, { public_meetups_only: true }],
  ['Use delayed posting by default', true, { delayed_post_default: true }],
  ['New personalized recommendations', false, { notification_preferences: { new_recommendation: false } }],
])('%s: sends its own switch, and stays after a reload', async (name, on, patch) => {
  const view = await open();
  await turn(name, on);
  await waitFor(() => expect(sent).toEqual([patch]));
  expect(isOn('Events that match your interests')).toBe(false); // its neighbor, which was not sent
  await again(view);
  expect(isOn(name)).toBe(on);
  expect(isOn('Events that match your interests')).toBe(false);
});

it('the places where somebody can be shown can be changed while the boost is off', async () => {
  const view = await open();
  expect(isOn("Boost my visibility when I'm active")).toBe(false);
  await tap('Where you can be shown');
  expect(isOn('Recommend me for Trip Crew')).toBe(false);
  await turn('Show me in Nearby Travelers', false);
  await waitFor(() => expect(sent).toEqual([{ visibility_sub_controls: { show_in_nearby: false } }]));
  expect(isOn('Recommend me for Trip Crew')).toBe(false);
  await again(view);
  await tap('Where you can be shown');
  expect([isOn('Show me in Nearby Travelers'), isOn('Recommend me for Trip Crew'), isOn('Recommend my events to others')]).toEqual([false, false, true]);
});

it.each([
  ['Very safe only', { safety_preference: 'very_safe' }],
  ['Private', { location_privacy_mode: 'private' }],
  ['Full sharing', { location_privacy_mode: 'full_sharing' }],
])('%s says what it does, and is shown after a reload', async (name, patch) => {
  const view = await open();
  expect(screen.getByRole('button', { name }).props.accessibilityHint.length).toBeGreaterThan(20);
  await tap(name);
  await waitFor(() => expect(sent).toEqual([patch]));
  await again(view);
  expect(isPicked(name)).toBe(true);
});

it('the location choices say which of them stands for a mode that the page does not have', async () => {
  await open();
  const says = (name: string) => screen.getByRole('button', { name }).props.accessibilityHint as string;
  expect(says('City only')).toMatch(/Also marked for Trusted circle: then people nearby don't see where you are, and only your circle can see your area\./);
  expect(says('Full sharing')).toMatch(/Also marked for Live during activity: then only while an activity is running, otherwise your city\./);
});

it('a tap on City only sends nothing when it is marked already: it may stand for Trusted circle', async () => {
  await open();
  await tap('City only');
  await tap('Private');
  await waitFor(() => expect(sent).toEqual([{ location_privacy_mode: 'private' }]));
});

it('a tap on Full sharing is always sent: it can be marked only because the posts show more than the city', async () => {
  await open();
  await tap('Full sharing');
  await waitFor(() => expect(sent).toHaveLength(1));
  await waitFor(() => expect(isPicked('Full sharing')).toBe(true));
  await tap('Full sharing');
  await waitFor(() => expect(sent).toEqual([{ location_privacy_mode: 'full_sharing' }, { location_privacy_mode: 'full_sharing' }]));
});

it('a refused change goes back to what is stored', async () => {
  await open();
  refuse = true;
  await tap('No clubs');
  await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Check your settings', expect.any(String)));
  await waitFor(() => expect(isPicked('No clubs')).toBe(false));
});

it('a change made in the location settings is there when the page comes back', async () => {
  await open();
  stored.location_privacy_mode = 'private';
  await act(async () => { mockFocus.at(-1)!(); });
  await waitFor(() => expect(isPicked('Private')).toBe(true));
});

it('coming back while a change is still being saved does not bring the old value back', async () => {
  await open();
  const answer = global.fetch as jest.Mock, serve = answer.getMockImplementation()!;
  let saved!: () => void;
  // The save waits; a read that started meanwhile answers last, with what was stored when it started.
  answer.mockImplementation(async (url: string, init: { method?: string }) => {
    if (!new URL(url).pathname.endsWith('/me/preferences')) return serve(url, init);
    if (init.method === 'PATCH') { await new Promise<void>((resolve) => { saved = resolve; }); return serve(url, init); }
    const old = await serve(url, init), body = await old.json();
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { ...old, json: async () => body };
  });
  const tapped = tap('Private'); // ends only with the save
  while (!saved) await new Promise((resolve) => setTimeout(resolve, 5));
  await act(async () => { mockFocus.at(-1)!(); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); saved(); await new Promise((resolve) => setTimeout(resolve, 250)); });
  await tapped;
  expect(stored.location_privacy_mode).toBe('private');
  expect(isPicked('Private')).toBe(true);
});

it('what a card hid is listed here, and taking it off shows such cards again', async () => {
  let hidden!: ReturnType<typeof useHiddenChoices>;
  const Probe = () => { hidden = useHiddenChoices(); return null; };
  await render(<Probe />);
  await act(async () => { await hideChoice('category', 'Nightlife'); });
  expect(isHiddenCard(hidden, { category: 'nightlife' })).toBe(true);
  sent = [];
  const view = await open();
  const chips = screen.getAllByRole('button', { name: 'nightlife' });
  await fireEvent.press(chips[chips.length - 1]!); // the first one is the interest
  await waitFor(() => expect(sent).toEqual([{ list_changes: { hidden_categories: { remove: ['nightlife'] } } }]));
  expect(isHiddenCard(hidden, { category: 'nightlife' })).toBe(false);
  await again(view);
  expect(screen.getAllByRole('button', { name: 'nightlife' })).toHaveLength(1);
});

it('Compass Sense: two quick taps on two switches are both saved, and a refused one goes back', async () => {
  await open();
  await screen.findByRole('switch', { name: 'Saved events' });
  let answer = () => {};
  slow = new Promise((resolve) => { answer = resolve; });
  await turn('Saved events', false);
  await turn('Weather changes', false); // before the first one was answered
  expect([isOn('Saved events'), isOn('Weather changes')]).toEqual([false, false]);
  await act(async () => { answer(); });
  await waitFor(() => expect(sentSense).toEqual([{ categories: { events: false } }, { categories: { weather: false } }]));
  await waitFor(() => expect([isOn('Saved events'), isOn('Weather changes')]).toEqual([false, false]));
  refuse = true;
  await turn('Saved events', true);
  await waitFor(() => expect(Alert.alert).toHaveBeenCalled());
  expect(isOn('Saved events')).toBe(false);
});

it('every choice is high and wide enough for a finger', async () => {
  await open();
  for (const name of ['food', 'solo']) expect(StyleSheet.flatten(screen.getByRole('button', { name }).props.style)).toMatchObject({ minHeight: 44, minWidth: 44 });
});
