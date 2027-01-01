/**
 * The city board: every category as a tile, with the number the server gave and with none where it gave none.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { CityBoard } from '../CityBoard.tsx';
import { getDiscoveryCategoryCounts } from '../../../../services/discovery.ts';

let mockFlags: Record<string, boolean>;
// NOTE: intentionally exhaustive, the provider fetches the flags; each case sets its own.
jest.mock('../../../../context/FeatureFlagsContext', () => ({ useFeatureFlags: () => ({ isEnabled: (key: string) => mockFlags[key] === true }) }));
// NOTE: intentionally exhaustive, the counts service loads the Supabase client and never uses it here.
jest.mock('../../../../lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: false }));
// NOTE: intentionally exhaustive, the token is all that the service reads from this module.
jest.mock('../../../../services/apiToken', () => ({ freshToken: async () => 'tok-123' }));

const onCategory = jest.fn(), onNavigate = jest.fn(), onLayover = jest.fn();
const board = (counts: React.ComponentProps<typeof CityBoard>['counts'] = {}) => <CityBoard city="Tokyo" counts={counts} onCategory={onCategory} onNavigate={onNavigate} onLayover={onLayover} />;
beforeEach(() => { jest.clearAllMocks(); mockFlags = { local_guides_enabled: true }; });

it('shows the number of each category that was counted, and no number for one that was not', async () => {
  await render(board({ food: 1240, places: 1, beaches: 0, events: 8 }));
  expect(within(screen.getByTestId('city-board-food')).getByText('1,240 places')).toBeTruthy();
  expect(within(screen.getByTestId('city-board-places')).getByText('1 place')).toBeTruthy();
  expect(within(screen.getByTestId('city-board-events')).getByText('8 listed')).toBeTruthy();
  expect(within(screen.getByTestId('city-board-beaches')).getByText('None listed yet')).toBeTruthy();
  for (const [tile, name] of [['nightlife', 'Go out'], ['activities', 'Parks and play'], ['transport', 'Get around']]) {
    expect(screen.getByTestId(`city-board-${tile}`).props.accessibilityLabel).toBe(name);
  }
});

it('says "None listed yet" only where every source answered', async () => {
  const refusal = { class: 'upstream_unavailable', code: 'overpass_unavailable', route: 'GET /discovery', coverage: 'partial', failedSources: ['overpass'] };
  const answers: Record<string, object> = { food: { total: 0, refusal }, nightlife: { total: 7, refusal }, beaches: { total: 0 } };
  const realFetch = global.fetch, realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  global.fetch = jest.fn(async (url: string) => {
    const body = { places: [], ...(answers[new URL(url).searchParams.get('category') ?? ''] ?? { total: 3 }) };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  try {
    await render(board(await getDiscoveryCategoryCounts('Tokyo')));
  } finally {
    global.fetch = realFetch;
    if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  }
  // A source failed and the others held nothing: the tile has its name and nothing else.
  expect(screen.getByTestId('city-board-food').props.accessibilityLabel).toBe('Eat');
  expect(within(screen.getByTestId('city-board-food')).queryByText('None listed yet')).toBeNull();
  // A source failed and the others held places: these are real.
  expect(within(screen.getByTestId('city-board-nightlife')).getByText('7 places')).toBeTruthy();
  // Every source answered, and there is nothing.
  expect(within(screen.getByTestId('city-board-beaches')).getByText('None listed yet')).toBeTruthy();
});

it('opens the tab of each category', async () => {
  await render(board());
  const tabs = ['food', 'places', 'nightlife', 'events', 'beaches', 'activities', 'transport'];
  for (const tab of tabs) await fireEvent.press(screen.getByTestId(`city-board-${tab}`));
  expect(onCategory.mock.calls.map(([tab]) => tab)).toEqual(tabs);
});

it('leads to the gems, the trails of this city, Layover Mode and the page for guides', async () => {
  await render(board());
  await fireEvent.press(screen.getByTestId('city-board-gems'));
  await fireEvent.press(screen.getByTestId('city-board-guides'));
  await fireEvent.press(screen.getByTestId('discovery-link-trails'));
  await fireEvent.press(screen.getByTestId('discovery-link-layover'));
  expect(onNavigate.mock.calls.map(([href]) => href)).toEqual(['/gems', '/gems/become-guide', '/trails?destination=Tokyo']);
  expect(onLayover).toHaveBeenCalledTimes(1);
});

it('does not offer the page for guides while local guides are switched off', async () => {
  mockFlags = {};
  await render(board());
  expect(screen.queryByTestId('city-board-guides')).toBeNull();
  expect(screen.getByTestId('city-board-gems')).toBeTruthy();
});
