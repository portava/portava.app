/**
 * Local Guide page without a guide to show: its header with the way back is there while the server does not answer,
 * after the page gave up, and when the link names nobody. The real services run; only `fetch` is faked.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const mockParams: { userId?: string } = {};
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: jest.fn() },
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => mockParams,
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — requireActual pulls native-module internals that are not safe under jest.
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => 'account-a' }));

import { router } from 'expo-router';
import GuideProfileScreen from '../guide.tsx';

const canGoBack = router.canGoBack as jest.Mock, back = router.back as jest.Mock, replace = router.replace as jest.Mock;
const realFetch = globalThis.fetch;
beforeEach(() => {
  jest.useFakeTimers();
  [canGoBack, back, replace].forEach((f) => f.mockReset());
  canGoBack.mockReturnValue(true);
  globalThis.fetch = jest.fn(() => new Promise<never>(() => {}));
});
afterEach(() => { jest.useRealTimers(); globalThis.fetch = realFetch; });
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const leave = async (times: number) => {
  expect(screen.getByText('Local Guide')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(back).toHaveBeenCalledTimes(times);
};

it('can be left while it loads and after it failed', async () => {
  mockParams.userId = 'guide-1';
  await render(<GuideProfileScreen />);
  await wait(1_000);
  await leave(1);
  await wait(15_000);
  expect(screen.getByText('This guide could not be loaded.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  await leave(2);
});

it('can be left when the link names nobody, also when nothing lies below it', async () => {
  delete mockParams.userId;
  await render(<GuideProfileScreen />);
  expect(screen.getByText('Guide not found')).toBeTruthy();
  await leave(1);
  canGoBack.mockReturnValue(false);
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(replace).toHaveBeenCalledWith('/(tabs)/discovery');
});
