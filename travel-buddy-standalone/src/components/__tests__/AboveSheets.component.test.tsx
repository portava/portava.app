/**
 * What must be seen at once: over an open sheet of an iPhone, next to an alert, and after the app was away.
 * Played is the phone itself (iphoneSheets.tsx).
 */
import React from 'react';
import { AppState, Keyboard, Modal, Platform, Text, type AppStateStatus } from 'react-native';
import { act, cleanup, render, screen } from '@testing-library/react-native';
import { MOVE_MS, phone, wait } from './iphoneSheets.tsx';
import { AboveSheets } from '../AboveSheets.tsx';
import { browserSessionStore } from '../../lib/browserSessionStore.ts';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('./iphoneSheets.tsx').IphoneModal }));
jest.mock('react-native-screens', () => ({ ...jest.requireActual('react-native-screens'), FullWindowOverlay: require('./iphoneSheets.tsx').IphoneLayer }));
jest.mock('../../lib/browserSessionStore.ts', () => ({ browserSessionStore: { acquireBlock: jest.fn() } }));

const Asking = ({ asks }: { asks: boolean }) => <AboveSheets visible={asks}><Text>Are you safe?</Text></AboveSheets>;
const sees = (words: string) => screen.queryByText(words) !== null;
const appIs = (state: AppStateStatus) => Object.defineProperty(AppState, 'currentState', { configurable: true, writable: true, value: state });
const listeners = new Set<(state: AppStateStatus) => void>();
const app = (state: AppStateStatus) => act(async () => { [...listeners].forEach(tell => tell(state)); });

beforeEach(() => {
  jest.useFakeTimers();
  phone.reset();
  listeners.clear();
  jest.mocked(browserSessionStore.acquireBlock).mockReset().mockImplementation(() => jest.fn());
  appIs('active');
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_event: string, tell: (state: AppStateStatus) => void) => {
    listeners.add(tell);
    return { remove: () => { listeners.delete(tell); } };
  }) as never);
  jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
});
afterEach(async () => {
  await cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('blocks browsing for each urgent opening and releases once on hide or unmount', async () => {
  const firstRelease = jest.fn();
  const secondRelease = jest.fn();
  jest.mocked(browserSessionStore.acquireBlock)
    .mockReturnValueOnce(firstRelease)
    .mockReturnValueOnce(secondRelease);
  const view = await render(<Asking asks={false} />);
  expect(browserSessionStore.acquireBlock).not.toHaveBeenCalled();

  await view.rerender(<Asking asks />);
  await view.rerender(<Asking asks />);
  expect(browserSessionStore.acquireBlock).toHaveBeenCalledTimes(1);
  expect(firstRelease).not.toHaveBeenCalled();

  await view.rerender(<Asking asks={false} />);
  expect(firstRelease).toHaveBeenCalledTimes(1);

  await view.rerender(<Asking asks />);
  expect(browserSessionStore.acquireBlock).toHaveBeenCalledTimes(2);
  expect(secondRelease).not.toHaveBeenCalled();

  await view.unmount();
  expect(firstRelease).toHaveBeenCalledTimes(1);
  expect(secondRelease).toHaveBeenCalledTimes(1);
});

it('comes up at once over an open sheet, puts the keyboard away, and leaves the sheet open under it', async () => {
  const page = (asks: boolean) => <><Modal visible><Text>Comments</Text></Modal><Asking asks={asks} /></>;
  await render(page(false));
  await wait(MOVE_MS + 50);
  expect([sees('Comments'), sees('Are you safe?')]).toEqual([true, false]);
  await screen.rerender(page(true));
  expect([sees('Are you safe?'), jest.mocked(Keyboard.dismiss).mock.calls.length]).toEqual([true, 1]);
  await wait(1000);
  await screen.rerender(page(false));
  await wait(MOVE_MS + 50);
  expect([sees('Comments'), sees('Are you safe?'), phone.page.up?.state, phone.frozen, listeners.size]).toEqual([true, false, 'open', false, 0]);
});

it('asked for while an alert is closing, it does not go with it', async () => {
  const alert = phone.alert();
  await render(<Asking asks />);
  await wait(300);
  await act(async () => { alert.close(); });
  await wait(1000);
  expect(sees('Are you safe?')).toBe(true);
});

it('asked for while the app is away, it is there once the app is back', async () => {
  appIs('background');
  phone.goAway();
  await render(<Asking asks />);
  await wait(3000);
  phone.comeBack();
  await app('inactive');
  await app('active');
  expect(sees('Are you safe?')).toBe(true);
});

it.each(['active', 'background'] as const)('asked for while the app is %s, it does not cover an alert that it opens itself', async state => {
  appIs(state);
  await render(<Asking asks />);
  await wait(1000);
  if (state === 'background') await app('active');
  const alert = phone.alert();
  // As after a question of the system, such as the one about the microphone.
  await app('inactive');
  await app('active');
  await wait(1000);
  expect([alert.covered(), sees('Are you safe?')]).toEqual([false, true]);
});

it('stays a Modal elsewhere', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await render(<Asking asks />);
  await wait(MOVE_MS + 50);
  expect([phone.page.up?.state, sees('Are you safe?')]).toEqual(['open', true]);
});
