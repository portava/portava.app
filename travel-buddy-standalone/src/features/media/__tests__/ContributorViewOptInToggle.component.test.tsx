/** The choice to be asked for live views: it says what this device knows, for this account, and claims nothing else. */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ContributorViewOptInToggle, optInStorageKey, SHARED_OPT_IN_KEY } from '../components/ContributorViewOptInToggle.tsx';
import { setContributorViewOptIn } from '../services/viewRequest.ts';

let mockUser: string | null = 'ann', mockOn = true;
// NOTE: intentionally exhaustive, the account is the only session field the choice reads.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockUser }) }));
// NOTE: intentionally exhaustive, the real context reads the network.
jest.mock('../../../context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => mockOn }) }));
jest.mock('../services/viewRequest.ts', () => ({ ...jest.requireActual('../services/viewRequest.ts'), setContributorViewOptIn: jest.fn() }));

const send = jest.mocked(setContributorViewOptIn);
const yes = () => screen.getByTestId('view-opt-in-yes'), no = () => screen.getByTestId('view-opt-in-no');
const marked = (row: ReturnType<typeof yes>) => row.props.accessibilityState.checked;
const show = async () => { const view = await render(<ContributorViewOptInToggle />); await act(async () => {}); return view; };
beforeEach(async () => { jest.clearAllMocks(); mockUser = 'ann'; mockOn = true; await AsyncStorage.clear(); send.mockResolvedValue({ ok: true } as never); });

it('marks neither answer while nothing is known here, and sends nothing by itself', async () => {
  // What the old key for everybody held may be another person's choice.
  await AsyncStorage.setItem(SHARED_OPT_IN_KEY, 'true');
  await show();
  expect([marked(yes()), marked(no())]).toEqual([false, false]);
  expect(screen.getByText(/^No choice is saved on this device\. One you made before, or on another device, still counts\./)).toBeTruthy();
  expect(send).not.toHaveBeenCalled();
  expect(await AsyncStorage.getItem(SHARED_OPT_IN_KEY)).toBeNull();
});

it('somebody who said yes on another phone can say no here', async () => {
  await show();
  await act(async () => { await fireEvent.press(no()); });
  expect(send).toHaveBeenCalledWith(false, null);
  expect(marked(no())).toBe(true);
  expect(screen.getByText(/^This is the last choice you saved on this device\./)).toBeTruthy();
  expect(await AsyncStorage.getItem(optInStorageKey('ann'))).toBe('false');
});

it('the next account on this phone does not see the choice of the last one', async () => {
  await AsyncStorage.setItem(optInStorageKey('ann'), 'true');
  const view = await show();
  expect(marked(yes())).toBe(true);
  mockUser = 'ben';
  await view.rerender(<ContributorViewOptInToggle />);
  await act(async () => {});
  expect([marked(yes()), marked(no())]).toEqual([false, false]);
});

it('goes back, stores nothing and says so when the server did not take it', async () => {
  send.mockResolvedValue({ ok: false } as never);
  await show();
  await act(async () => { await fireEvent.press(yes()); });
  expect([marked(yes()), marked(no())]).toEqual([false, false]);
  expect(screen.getByText('We could not confirm that change. Please try again.')).toBeTruthy();
  expect(await AsyncStorage.getItem(optInStorageKey('ann'))).toBeNull();
});

it('calls a choice saved only once the server took it, and says nothing about the device before that was read', async () => {
  let answer!: (value: never) => void, read!: (value: string | null) => void;
  send.mockReturnValue(new Promise(resolve => { answer = resolve as never; }));
  jest.mocked(AsyncStorage.getItem).mockReturnValueOnce(new Promise(resolve => { read = resolve; }));
  await show();
  expect(screen.queryByText(/on this device/)).toBeNull();
  await act(async () => { read(null); });
  expect(screen.getByText(/^No choice is saved on this device/)).toBeTruthy();
  await fireEvent.press(yes());
  expect(screen.getByText('Saving your choice…')).toBeTruthy();
  expect(screen.queryByText(/last choice you saved/)).toBeNull();
  await act(async () => { answer({ ok: true } as never); });
  expect(screen.queryByText('Saving your choice…')).toBeNull();
  expect(screen.getByText(/^This is the last choice you saved on this device/)).toBeTruthy();
});

it('a device that cannot be read is not taken for somebody who never chose', async () => {
  jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error('locked'));
  await show();
  expect([marked(yes()), marked(no())]).toEqual([false, false]);
  expect(screen.getByText(/still counts/)).toBeTruthy();
});

it('keeps what the server took although the page was left meanwhile', async () => {
  let answer!: (value: never) => void;
  send.mockReturnValue(new Promise(resolve => { answer = resolve as never; }));
  const view = await show();
  await fireEvent.press(yes());
  await view.unmount();
  await act(async () => { answer({ ok: true } as never); });
  expect(await AsyncStorage.getItem(optInStorageKey('ann'))).toBe('true');
});

it('is not there without the flag or without an account', async () => {
  mockOn = false;
  const view = await show();
  expect(view.toJSON()).toBeNull();
  mockOn = true; mockUser = null;
  await view.rerender(<ContributorViewOptInToggle />);
  expect(view.toJSON()).toBeNull();
});
