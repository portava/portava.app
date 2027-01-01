/** The page after a crash of the whole app, and the one after a crash of a single screen: what they say, and the ways on. */
import React from 'react';
import { Platform, Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ErrorFallback } from '@/components/ErrorFallback';
import { ScreenErrorFallback } from '@/components/ScreenErrorFallback';

const mockReload = jest.fn(async () => {});
// NOTE: only what the page uses: the real one restarts the app.
jest.mock('expo', () => ({ reloadAppAsync: () => mockReload() }));
const mockRouter = { canGoBack: jest.fn(() => true), back: jest.fn(), replace: jest.fn() };
// NOTE: only what the page uses; the real module needs a navigator around it.
jest.mock('expo-router', () => ({ get router() { return mockRouter; } }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const error = new Error('sample');
beforeEach(() => { jest.clearAllMocks(); mockRouter.canGoBack.mockReturnValue(true); });

it('the app crashed: the boundary draws the page, and it restarts the app', async () => {
  const said = jest.spyOn(console, 'error').mockImplementation(() => {}); // React names every caught error
  const Broken = () => { throw error; };
  await render(<ErrorBoundary><Broken /></ErrorBoundary>);
  expect(screen.getByRole('header', { name: 'Something went wrong' })).toBeTruthy();
  expect(screen.getByText('Please reload the app to continue.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(mockReload).toHaveBeenCalledTimes(1);
  said.mockRestore();
});

it('a restart that fails draws the app again', async () => {
  const said = jest.spyOn(console, 'error').mockImplementation(() => {});
  mockReload.mockRejectedValueOnce(new Error('no restart here'));
  const reset = jest.fn();
  await render(<ErrorFallback error={error} resetError={reset} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(reset).toHaveBeenCalledTimes(1);
  said.mockRestore();
});

it('in a browser, where a restart opens the same address again, there is a way to the start page', async () => {
  const system = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
  const page = await render(<ErrorFallback error={error} resetError={jest.fn()} />);
  expect(screen.queryByRole('button', { name: 'Go to the start page' })).toBeNull(); // a phone starts there by itself
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'web' });
  try {
    await page.rerender(<ErrorFallback error={error} resetError={() => {}} />);
    expect(screen.getByRole('button', { name: 'Go to the start page' })).toBeTruthy();
  } finally { Object.defineProperty(Platform, 'OS', system); }
});

it.each([
  ['back', true, [1, []]],
  ['to the start page when nothing lies below', false, [0, [['/']]]],
] as const)('one screen crashed: "Go back" leads %s', async (_where, below, [back, replaced]) => {
  mockRouter.canGoBack.mockReturnValue(below);
  const reset = jest.fn();
  await render(<><Text>The tab bar</Text><ScreenErrorFallback error={error} resetError={reset} /></>);
  expect(screen.getByRole('header', { name: 'This screen ran into a problem' })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Go back' }));
  expect(mockRouter.back).toHaveBeenCalledTimes(back);
  expect(mockRouter.replace.mock.calls).toEqual(replaced);
  expect(reset).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(reset).toHaveBeenCalledTimes(1);
  expect(mockReload).not.toHaveBeenCalled();
});
