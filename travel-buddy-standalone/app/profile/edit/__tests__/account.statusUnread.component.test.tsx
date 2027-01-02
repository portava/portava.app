/**
 * Settings → Account when the account status cannot be read.
 *
 * An unread status looked like an active account: "Deactivate account" was offered to somebody
 * whose account may be deactivated already, and "Reactivate account" was missing.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, render, screen, fireEvent } from '@testing-library/react-native';
import AccountScreen from '../account.tsx';
import { deactivateAccount, getAccountStatus } from '../../../../src/services/profile.ts';

// NOTE: intentionally exhaustive; the screen only calls router.replace on log out.
jest.mock('expo-router', () => ({ router: { replace: jest.fn(), push: jest.fn(), back: jest.fn() } }));
jest.mock('../../../../src/services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../../src/services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => ({ ownerId: 'mira', sessionId: 'mira', isCurrent: () => true, invalidate: jest.fn() }),
}));
// NOTE: intentionally exhaustive; the screen reads the session email once.
jest.mock('../../../../src/lib/supabase', () => ({
  supabase: { auth: { getSession: () => Promise.resolve({ data: { session: { user: { id: 'mira', email: 'mira@example.test' } } } }) } },
}));
// NOTE: intentionally exhaustive; one signed-in person.
const mockSignOut = jest.fn(async () => {});
jest.mock('../../../../src/context/SessionContext', () => ({
  useSession: () => ({ signOut: mockSignOut, userId: 'mira', isAuthed: true, configured: true }),
}));
jest.mock('../../../../src/services/profile', () => ({
  ...jest.requireActual('../../../../src/services/profile'),
  getAccountStatus: jest.fn(),
  deactivateAccount: jest.fn(),
}));
// NOTE: the question about a running location share has its own suite.
jest.mock('../../../../src/features/trips/crew/ownShares.ts', () => ({ mayLogOut: async () => true }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive; inset hooks have no native side under jest.
jest.mock('../../../../src/hooks/useBottomInset', () => ({
  PlainBottomFiller: () => null, useBottomInset: () => 0, useLayoverAwareBottomInset: () => 0,
}));

const read = getAccountStatus as jest.Mock;

it.each([
  ['an answer that says it failed', () => read.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'db_error' })],
  ['a read that throws', () => read.mockRejectedValueOnce(new Error('offline'))],
])('offers neither change after %s, and the right one after a retry', async (_how, fail) => {
  read.mockReset();
  fail();
  read.mockResolvedValue({ ok: true, data: { accountStatus: 'deactivated' } });
  await render(<AccountScreen />);
  const retry = await screen.findByTestId('account-status-retry');
  expect(screen.queryByText('Deactivate account')).toBeNull();
  expect(screen.queryByText('Reactivate account')).toBeNull();
  expect(screen.getByText('Log out')).toBeTruthy();
  expect(screen.getByText('Delete account')).toBeTruthy();

  await fireEvent.press(retry);
  await screen.findByText('Reactivate account');
  expect(screen.queryByTestId('account-status-retry')).toBeNull();
  expect(screen.queryByText('Deactivate account')).toBeNull();
});

it('CONTROL: a status that was read shows no retry', async () => {
  read.mockReset().mockResolvedValue({ ok: true, data: { accountStatus: 'active' } });
  await render(<AccountScreen />);
  await screen.findByText('Deactivate account');
  expect(screen.queryByTestId('account-status-retry')).toBeNull();
});

it('signs out on every device after deactivating, and only on this one with "Log out"', async () => {
  read.mockReset().mockResolvedValue({ ok: true, data: { accountStatus: 'active' } });
  jest.mocked(deactivateAccount).mockResolvedValue({ ok: true, data: { deactivated: true, reactivateUntil: '2027-12-24' } } as Awaited<ReturnType<typeof deactivateAccount>>);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<AccountScreen />);
  await fireEvent.press(await screen.findByText('Deactivate account'));
  await act(async () => { alert.mock.calls.at(-1)![2]!.find(button => button.text === 'Deactivate')!.onPress!(); });
  expect(mockSignOut.mock.calls).toEqual([['everywhere']]);
  await fireEvent.press(screen.getByText('Log out'));
  expect(mockSignOut.mock.calls).toEqual([['everywhere'], []]);
  alert.mockRestore();
});
