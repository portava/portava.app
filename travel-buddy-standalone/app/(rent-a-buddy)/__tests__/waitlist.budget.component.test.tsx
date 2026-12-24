/** Which budget the waitlist asks the server to store. Read from the request itself: the service drops what is no number. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => ({ city: 'Lisbon' }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => 'synthetic-token' }));

import Waitlist from '../waitlist';

const savedFetch = global.fetch;
beforeEach(() => {
  global.fetch = jest.fn(async () => ({ ok: true, status: 201, headers: { get: () => null }, json: async () => ({ ok: true }) })) as never;
});
afterEach(() => { global.fetch = savedFetch; });

/** Presses these choices, joins, and gives back what reached the server. */
async function sentAfter(...choices: string[]) {
  await render(<Waitlist />);
  for (const choice of choices) await fireEvent.press(screen.getByText(choice));
  await fireEvent.press(screen.getByText('Notify me when a Buddy is matched'));
  await screen.findByText("We'll find you a Buddy");
  const joins = (global.fetch as jest.Mock).mock.calls.filter(([url, init]) => String(url).endsWith('/api/rent-a-buddy/waitlist') && init?.method === 'POST');
  expect(joins).toHaveLength(1);
  return JSON.parse(joins[0][1].body);
}

// One number is all the column holds, numeric(8,2): the most the person would pay, as in the marketplace's own filter.
it.each([
  ['Under $20/hr', 20],
  ['$20–$40/hr', 40],
  ['$40–$70/hr', 70],
  ['Flexible', 999_999.99],
])('"%s" sends %d', async (choice, mostUsd) => {
  expect(await sentAfter(choice)).toEqual({ city: 'Lisbon', budgetUsd: mostUsd });
});

it('nothing chosen sends no budget, so it is not taken for "Flexible"', async () => {
  expect(await sentAfter()).toEqual({ city: 'Lisbon' });
});

it('a choice that was taken back sends no budget, and a changed one sends the last', async () => {
  expect(await sentAfter('Flexible', 'Flexible')).toEqual({ city: 'Lisbon' });
  (global.fetch as jest.Mock).mockClear();
  await screen.unmount();
  expect(await sentAfter('Flexible', '$20–$40/hr')).toEqual({ city: 'Lisbon', budgetUsd: 40 });
});
