/**
 * A banned or suspended account. The gate stands in the place of the whole app, so the way to ask for a review has to be
 * on the page itself: a button, and what to send with the request and what never to send.
 */
import React from 'react';
import { Linking, Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentional stub — what the server's 403 leaves in the session; the gate over the real provider is in AccountStatusGate.falseAuthWall.
const mockSession = { isAuthed: true, accountStatus: null, accountStatusLoaded: true, statusRefusal: 'forbidden' as string | null,
  reactivateUntil: null, selfRecoverableUntil: null, signOut: jest.fn(), refreshAccountStatus: jest.fn() };
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => mockSession }));
// NOTE: intentionally exhaustive — the module reaches the API client, and no recovery is offered here.
jest.mock('../../services/profile.ts', () => ({ reactivateAccount: jest.fn(), cancelAccountDeletion: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), SafeAreaView: jest.requireActual('react-native').View }));
import { AccountStatusGate } from '../AccountStatusGate.tsx';

const REVIEW = 'https://support.example.com/review';
const oldUrl = process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL;
let open: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks(); mockSession.statusRefusal = 'forbidden'; delete process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL;
  open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never);
});
afterEach(() => { open.mockRestore(); if (oldUrl === undefined) delete process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL; else process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL = oldUrl; });
const view = () => render(<AccountStatusGate><Text>Private app</Text></AccountStatusGate>);

it('opens the review contact where one is set, without anything about the account', async () => {
  process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL = REVIEW;
  await view();
  await fireEvent.press(screen.getByRole('button', { name: 'Request an account review' }));
  expect(open.mock.calls).toEqual([[REVIEW]]);
  expect(screen.queryByText(/support@/)).toBeNull(); expect(screen.queryByText('Private app')).toBeNull();
});
it('opens a mail to support where none is set', async () => {
  await view();
  await fireEvent.press(screen.getByRole('button', { name: 'Email support@portava.app' }));
  expect(open.mock.calls).toEqual([['mailto:support@portava.app']]);
  expect(screen.queryByText('Request an account review')).toBeNull();
});
it.each([['a contact', REVIEW], ['no contact', undefined]])('says what to include and what never to send, with %s', async (_what, url) => {
  if (url) process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL = url;
  await view();
  expect(screen.getByText(/Include your account email or handle and any decision reference you received\. Do not include your password, identity documents, or another person’s private details\./)).toBeTruthy();
});
it.each([
  ['a contact', REVIEW, 'Request an account review', /Could not open the appeal service\. Please try again\./],
  ['no contact', undefined, 'Email support@portava.app', /Could not open your mail app\. You can write to support@portava\.app from any device\./],
])('says so when it does not open, and can be pressed again, with %s', async (_what, url, name, said) => {
  if (url) process.env.EXPO_PUBLIC_ACCOUNT_APPEAL_URL = url;
  open.mockRejectedValueOnce(new Error('nothing opens this'));
  await view();
  await fireEvent.press(screen.getByRole('button', { name }));
  expect(await screen.findByText(said)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name }));
  expect(open).toHaveBeenCalledTimes(2); expect(screen.queryByText(said)).toBeNull();
});
it.each(['unauthenticated', null])('is not offered when the account is not restricted (%s)', async (refusal) => {
  mockSession.statusRefusal = refusal;
  await view();
  expect(screen.queryByText(/review|support@|password, identity/)).toBeNull();
});
