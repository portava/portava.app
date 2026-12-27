/**
 * The word that a stamp was earned hangs above every page, and above what takes the pages away when an account ends. So
 * it has to go with its account by itself: it names a place that somebody has been to.
 */
import React from 'react';
import { Pressable, Text } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StampEarnedToastProvider, useStampToast } from '../StampEarnedToast.tsx';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
const mockStamps = jest.fn();
jest.mock('../../../services/stamps.ts', () => ({ ...jest.requireActual('../../../services/stamps.ts'), getMyRecentStamps: () => mockStamps() }));

const stamp = (id: string, city: string) => ({ id, city, sourceType: 'trip', earnedAt: new Date().toISOString(), titleOverride: null, definition: null });
const NONE = { ok: true, data: [] };

function login(uid: string | null) {
  emitObservedAuthEvent(uid ? 'SIGNED_IN' : 'SIGNED_OUT', uid ? observedOwnerSession(uid, `s-${uid}`) : null);
  setDiscoveryViewerFromSession(uid);
}
function Page() {
  const { checkForNewStamps } = useStampToast();
  return <Pressable testID="done" onPress={() => checkForNewStamps(0)}><Text>page</Text></Pressable>;
}
async function open() {
  mockStamps.mockResolvedValue(NONE);
  await render(<StampEarnedToastProvider><Page /></StampEarnedToastProvider>);
  await act(async () => {}); // the first read is through
}
async function annEarns(...stamps: unknown[]) {
  mockStamps.mockResolvedValue({ ok: true, data: stamps });
  await fireEvent.press(screen.getByTestId('done'));
}

beforeEach(async () => { await AsyncStorage.clear(); mockStamps.mockReset(); setDiscoveryViewerFromSession('ann'); seedObservedOwnerSession('ann', 's-ann'); });
afterEach(() => { disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

it.each([['nobody', null], ['another account', 'ben']])('goes, with those that wait, when %s follows', async (_who, next) => {
  await open();
  await annEarns(stamp('s1', 'Osaka'), stamp('s2', 'Kyoto'));
  await waitFor(() => expect(screen.getByText(/Osaka/)).toBeTruthy());
  await act(async () => { login(next); });
  expect(screen.queryByText(/Osaka|Kyoto/)).toBeNull();
  await act(async () => {});
  expect(screen.queryByText('Passport Stamp Earned 🌍')).toBeNull();
});

it('an answer that comes after the account has changed is not shown', async () => {
  await open();
  let answer!: (value: unknown) => void;
  mockStamps.mockReturnValue(new Promise((done) => { answer = done; }));
  await fireEvent.press(screen.getByTestId('done'));
  await act(async () => { login('ben'); });
  await act(async () => { answer({ ok: true, data: [stamp('s1', 'Osaka')] }); });
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  expect(screen.queryByText(/Osaka/)).toBeNull();
});

it('stays for the same person while the login cannot be renewed, and after', async () => {
  await open();
  await annEarns(stamp('s1', 'Osaka'));
  await waitFor(() => expect(screen.getByText(/Osaka/)).toBeTruthy());
  await act(async () => { openDiscoveryLease(null); });
  expect(screen.getByText(/Osaka/)).toBeTruthy();
  await act(async () => { login('ann'); });
  expect(screen.getByText(/Osaka/)).toBeTruthy();
});

it('the next account sees its own', async () => {
  await open();
  await annEarns(stamp('s1', 'Osaka'));
  await waitFor(() => expect(screen.getByText(/Osaka/)).toBeTruthy());
  await act(async () => { login('ben'); });
  mockStamps.mockResolvedValue({ ok: true, data: [stamp('b1', 'Lisbon')] });
  await fireEvent.press(screen.getByTestId('done'));
  await waitFor(() => expect(screen.getByText(/Lisbon/)).toBeTruthy());
});
