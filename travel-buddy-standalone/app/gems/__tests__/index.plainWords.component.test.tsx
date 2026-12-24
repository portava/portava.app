/** Hidden Gems: no code of the server on the page, and buttons whose name is their word alone, without the icon's character. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import GemsScreen from '../index.tsx';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

it.each([
  ['a code', { ok: false, status: 404, json: async () => ({ error: 'feature_disabled' }) }, 'Failed to load gems'],
  ['a page of the proxy', { ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected character'); } }, 'Failed to load gems'],
])('%s is not shown', async (_what, answer, said) => {
  global.fetch = jest.fn().mockResolvedValue(answer) as unknown as typeof fetch;
  await render(<GemsScreen />);
  expect(await screen.findByText(said)).toBeTruthy();
});

it('no connection is named as such', async () => {
  global.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed')) as unknown as typeof fetch;
  await render(<GemsScreen />);
  expect(await screen.findByText('Failed to load gems. Check your connection.')).toBeTruthy();
});

it.each(['Submit', 'Near Me'])('%s has a name', async (name) => {
  global.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed')) as unknown as typeof fetch;
  await render(<GemsScreen />);
  expect(screen.getByRole('button', { name }).props.accessibilityLabel).toBe(name);
});
