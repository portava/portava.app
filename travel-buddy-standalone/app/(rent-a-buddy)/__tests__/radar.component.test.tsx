/**
 * Match Me: the radar of everybody who is free now.
 *
 * What it must never do is as important as what it shows: it says that the points are meeting areas, places nobody
 * whose area is unknown, sends no position, and asks for none.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { BuddyProfile } from '../../../src/services/rentABuddy';

let mockParams: Record<string, string> = {};
// NOTE: intentional stub — only the pushes and the way back are read.
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: the picker is another screen. This one gives Lisbon when it is open and its button is pressed.
jest.mock('../../../src/components/selectors/GlobalPlacePicker', () => ({
  GlobalPlacePicker: ({ visible, onSelect }: { visible: boolean; onSelect: (place: unknown) => void }) => (visible
    ? require('react').createElement(require('react-native').Text, { onPress: () => onSelect({ city: 'Lisbon', name: 'Lisbon', lat: 38.72, lng: -9.14 }) }, 'Pick Lisbon') : null),
}));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  getAvailableNow: jest.fn(), listBuddies: jest.fn(), getLaunchStatus: jest.fn(), searchBuddies: jest.fn(),
  runMatch: jest.fn(), saveMatchPreferences: jest.fn(), getMySavedBuddies: jest.fn(),
}));

import { router } from 'expo-router';
import * as service from '../../../src/services/rentABuddy';
import { ResolvedLocationContext } from '../../../src/context/locationContextValue';
import Radar from '../radar';

const on = (name: string) => (service as unknown as Record<string, jest.Mock>)[name]!;
const ok = (data: unknown) => ({ ok: true, data });
const buddy = (id: string, name: string, more: Partial<BuddyProfile> = {}): BuddyProfile => ({
  id, userId: `user-${id}`, displayName: name, city: 'Tokyo', country: 'Japan', categories: ['city'], languages: ['English'],
  verified: true, averageRating: 4.8, reviewCount: 12, hourlyRateUsd: 30, status: 'active', tagline: `${name} knows the city`, bio: null,
  coverPhotoUrl: null, responseTimeH: 1, distanceKm: null, meetupBaseLat: null, meetupBaseLng: null, verifiedAt: null, galleryUrls: [],
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...more,
} as BuddyProfile);
// Around the centre of the city, 1 km of latitude being 0.009 degrees.
const FAR = buddy('far', 'Fumi', { categories: ['food'] }), NEAR = buddy('near', 'Nana'), QUIET = buddy('quiet', 'Kei');
const AREAS = [
  { ...FAR, meetupBaseLat: 35.7462, meetupBaseLng: 139.6503 },
  { ...NEAR, meetupBaseLat: 35.6852, meetupBaseLng: 139.6503 },
  QUIET,
];
const settle = async () => { await act(async () => {}); await act(async () => {}); };
const open = async (params: Record<string, string> = { city: 'Tokyo', lat: '35.6762', lng: '139.6503' }) => {
  mockParams = params;
  const view = await render(<Radar />);
  await settle();
  return view;
};
/** The rows of the list, in their order. The drawn faces are hidden from screen readers. */
const rows = (...names: string[]) => screen.getAllByRole('button').map(b => b.props.accessibilityLabel).filter(label => names.includes(label));

beforeEach(() => {
  jest.clearAllMocks();
  on('getAvailableNow').mockResolvedValue(ok({ buddies: [FAR, QUIET, NEAR] }));
  on('listBuddies').mockResolvedValue(ok({ buddies: AREAS, total: 3 }));
  on('getLaunchStatus').mockResolvedValue({ ok: false });
  on('getMySavedBuddies').mockResolvedValue(ok({ buddies: [] }));
});

it('counts everybody who is free, says what the points are, and lists the same people nearest first', async () => {
  await open();
  expect(screen.getByRole('header', { name: '3 free now' })).toBeTruthy();
  expect(screen.getByText('The radar shows meeting areas they chose, not where they are right now.')).toBeTruthy();
  expect(screen.getByText('Distances from the center of Tokyo')).toBeTruthy();
  expect(rows('Fumi', 'Nana', 'Kei')).toEqual(['Nana', 'Fumi', 'Kei']);
  expect(screen.getByText('1 km')).toBeTruthy();
  expect(screen.getByText('7.8 km')).toBeTruthy();
  // Whoever shares no area is named, and placed nowhere.
  expect(screen.getByRole('header', { name: 'Free now, no area shared' })).toBeTruthy();
});

it('sends the city and nothing about where anybody is', async () => {
  const coords = { lat: 35.7, lng: 139.7 };
  mockParams = { city: 'Tokyo' };
  await render(
    <ResolvedLocationContext.Provider value={{ place: { city: 'Tokyo', lat: 35.7, lng: 139.7 }, coords, source: 'gps_live', freshness: 'fresh' } as never}><Radar /></ResolvedLocationContext.Provider>,
  );
  await settle();
  expect(screen.getByText('Distances from you')).toBeTruthy();
  expect(on('getAvailableNow').mock.calls).toEqual([['Tokyo']]);
  expect(on('listBuddies').mock.calls).toEqual([[{ city: 'Tokyo', available: 'now', perPage: 100 }]]);
  expect(JSON.stringify([...on('getLaunchStatus').mock.calls, ...on('searchBuddies').mock.calls])).not.toMatch(/35\.|139\./);
});

it('does not claim that nobody shares an area when the areas could not be read', async () => {
  on('listBuddies').mockResolvedValue({ ok: false, error: 'no_answer', transportFailed: true });
  await open();
  expect(screen.getByRole('header', { name: '3 free now' })).toBeTruthy();
  expect(screen.queryByText(/no area shared/)).toBeNull();
  expect(screen.getByText('Meeting areas could not be loaded, so the radar cannot place everyone.')).toBeTruthy();
  expect(screen.queryByText(/^Distances from/)).toBeNull();
});

it('a press raises the card of the person, with what can be done, and Back lowers it before it leaves', async () => {
  await open();
  await fireEvent.press(screen.getByRole('button', { name: 'Nana' }));
  expect(screen.getByText('Meeting area 1 km from the center')).toBeTruthy();
  for (const name of ['Book', 'View Profile', 'Save buddy', 'More options', 'Close']) expect(screen.getByRole('button', { name })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Book' }));
  expect(router.push).toHaveBeenLastCalledWith({ pathname: '/(rent-a-buddy)/checkout', params: { buddyId: 'near' } });
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(screen.queryByRole('button', { name: 'Book' })).toBeNull();
  expect(router.back).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(router.back).toHaveBeenCalledTimes(1);
});

it('a service narrows the people and the count, and everyone comes back', async () => {
  await open();
  await fireEvent.press(screen.getByRole('button', { name: 'City Explorer' }));
  expect(screen.getByRole('header', { name: '2 free now' })).toBeTruthy();
  expect(rows('Fumi', 'Nana', 'Kei')).toEqual(['Nana', 'Kei']);
  await fireEvent.press(screen.getByRole('button', { name: 'Everyone' }));
  expect(screen.getByRole('header', { name: '3 free now' })).toBeTruthy();
});

it('nobody free is said calmly, with the way to everybody', async () => {
  on('getAvailableNow').mockResolvedValue(ok({ buddies: [] }));
  on('listBuddies').mockResolvedValue(ok({ buddies: [], total: 0 }));
  await open();
  expect(screen.getByRole('header', { name: 'Nobody is free now' })).toBeTruthy();
  expect(screen.getByText('No Buddy in Tokyo is free right now. The radar looks again every minute.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'See all Buddies' }));
  expect(router.push).toHaveBeenLastCalledWith({ pathname: '/(rent-a-buddy)/search', params: { city: 'Tokyo', lat: '35.6762', lng: '139.6503', mode: 'results' } });
});

it('keeps its people when a browser measures it as 0 wide, which it does under the next page', async () => {
  await open();
  const radar = screen.getByTestId('buddy-radar', { includeHiddenElements: true });
  let column = radar.parent;
  while (column && !column.props.onLayout) column = column.parent;
  await fireEvent(column!, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 0, height: 0 } } });
  expect(rows('Fumi', 'Nana', 'Kei')).toEqual(['Nana', 'Fumi', 'Kei']);
  expect(screen.getByText(/^Distances from/)).toBeTruthy();
});

it('a failed read is an error with a retry, and never an empty city', async () => {
  on('getAvailableNow').mockResolvedValueOnce({ ok: false, error: 'no_answer', transportFailed: true });
  await open();
  expect(screen.queryByText(/is free right now/)).toBeNull();
  await fireEvent.press(screen.getByText('Try again'));
  await settle();
  expect(screen.getByRole('header', { name: '3 free now' })).toBeTruthy();
});

it('a closed gate keeps its own words', async () => {
  on('getAvailableNow').mockResolvedValue({ ok: false, error: 'feature_disabled', gate: 'rent_buddy_enabled' });
  await open();
  expect(screen.queryByText(/is free right now/)).toBeNull();
  expect(screen.getByTestId('radar-gate')).toBeTruthy();
});

describe('the five questions', () => {
  const ANSWERS = ['Nice to have', '$20 to $40/hr', 'Just me', 'Active and packed', 'Fully public only'];
  const answer = async (text: string) => { await fireEvent.press(screen.getByRole('button', { name: text })); };

  it('go one step back at a time and ask for a missing city last, with the answers kept', async () => {
    on('saveMatchPreferences').mockResolvedValue(ok({}));
    on('runMatch').mockResolvedValue(ok({ results: [{ ...NEAR, compatibilityScore: 90 }] }));
    await open({ quiz: '1' });
    expect(screen.getByText('Question 1 of 5')).toBeTruthy();
    expect(screen.getByText('A city is required to get matched with local Buddies. Tap to choose one.')).toBeTruthy();
    await answer('Yes, essential');
    expect(screen.getByText('Question 2 of 5')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('Question 1 of 5')).toBeTruthy();
    for (const text of ANSWERS) await answer(text);
    expect(on('runMatch')).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Pick Lisbon'));
    await settle();
    expect(on('runMatch')).toHaveBeenCalledTimes(1);
    const [city, prefs] = on('runMatch').mock.calls[0]!;
    expect(city).toBe('Lisbon');
    // Stepping back and answering again replaces that answer. The stored words are the ones from the start.
    expect(prefs.rawAnswers).toEqual({ language: 'Nice to have', budget: '$20–$40/hr', group: 'Just me', vibe: 'Active & packed', setting: 'Fully public only' });
    expect(screen.getByText('1 matched Buddy in Lisbon')).toBeTruthy();
  });

  it('light up who fits on the same radar, rank them below, and say honestly how many are free', async () => {
    on('saveMatchPreferences').mockResolvedValue(ok({}));
    on('runMatch').mockResolvedValue(ok({ results: [{ ...NEAR, compatibilityScore: 90 }, { ...buddy('later', 'Lena', { verified: false }), compatibilityScore: 70 }] }));
    const view = await open();
    await fireEvent.press(screen.getByRole('button', { name: 'Narrow it down' }));
    for (const text of ANSWERS) await answer(text);
    await settle();
    expect(screen.getByText('2 matched Buddies in Tokyo')).toBeTruthy();
    expect(screen.getByText('Ranked by compatibility')).toBeTruthy();
    expect(screen.getByText('1 of them is free now.')).toBeTruthy();
    expect(rows('Nana', 'Lena')).toEqual(['Nana', 'Lena']);
    // The reason is given only for a verified Buddy, as before.
    expect(screen.getAllByText('Matches your quiz answers for Tokyo')).toHaveLength(1);
    // Everybody else stays on the radar, dimmed.
    expect(view.getByTestId('buddy-radar', { includeHiddenElements: true })).toBeTruthy();
    // The number of people goes along to the appointments, as it did from the search.
    await fireEvent.press(screen.getByText('Match a fixed appointment'));
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/(rent-a-buddy)/appointments', params: { market: 'Tokyo', tripId: undefined, bookingDate: undefined, service: undefined, party: '1' } });
    // Somebody who is not free now has no meeting area to tell.
    await fireEvent.press(screen.getByRole('button', { name: 'Lena' }));
    expect(screen.queryByText(/Meeting area/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Show everyone' }));
    expect(screen.getByRole('header', { name: '3 free now' })).toBeTruthy();
  });

  it('nobody fits: what was answered, the waitlist with it, and ways to look wider', async () => {
    on('saveMatchPreferences').mockResolvedValue(ok({}));
    on('runMatch').mockResolvedValue(ok({ results: [] }));
    await open();
    await fireEvent.press(screen.getByRole('button', { name: 'Narrow it down' }));
    for (const text of ANSWERS) await answer(text);
    await settle();
    expect(screen.getByRole('header', { name: 'No matches in Tokyo right now' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Join the waitlist for Tokyo' }));
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/(rent-a-buddy)/waitlist', params: { city: 'Tokyo', budget: '40', notes: 'From Match quiz: Nice to have · $20–$40/hr · Just me · Active & packed · Fully public only' } });
    await fireEvent.press(screen.getByRole('button', { name: 'Relax budget' }));
    await settle();
    expect(on('runMatch').mock.calls.at(-1)![1].rawAnswers.budget).toBe('Flexible');
    expect(screen.queryByRole('button', { name: 'Relax budget' })).toBeNull();
  });
});
