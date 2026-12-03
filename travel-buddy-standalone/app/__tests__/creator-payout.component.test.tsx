import React from 'react';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';
import { router } from 'expo-router';
import Screen from '../settings/creator-payout';

let mockOwner: string | null = 'owner';
const mockFetch = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useFocusEffect: (effect: () => void | (() => void)) => require('react').useEffect(effect, [effect]),
}));
// NOTE: intentionally exhaustive — this screen reads only the current session owner.
jest.mock('../../src/context/SessionContext', () => ({ useSession: () => ({ userId: mockOwner }) }));
// NOTE: intentionally exhaustive — the synthetic session supplies no real credentials.
jest.mock('../../src/services/apiToken', () => ({
  freshToken: async () => mockOwner,
  isCurrentSessionToken: async (owner: string, token: string) => owner === mockOwner && token === mockOwner,
}));
// NOTE: intentionally exhaustive — the header is independent of the checklist and uses native animation.
jest.mock('../../src/components/ui/AppHeader', () => ({ AppHeader: () => null }));

const answer = (owner: string) => ({ payoutEligibility: {
  status: 'on_hold', payable: false, reason: 'Account review required.',
  checklist: [{ id: 'standing', label: 'Account in good standing', state: 'not_met' }],
  nextSteps: ['Review your account.'], appeal: { pathname: '/appeals', targetType: 'creator_payout_eligibility', targetId: owner },
} });
const response = (status: number, body: unknown) => ({ ok: status === 200, status, json: async () => body });
const originalFetch = global.fetch;
beforeEach(() => { jest.clearAllMocks(); mockOwner = 'owner'; global.fetch = mockFetch; });
afterEach(() => { global.fetch = originalFetch; });

it('shows the server checklist, next steps and the existing own appeal form', async () => {
  mockFetch.mockResolvedValue(response(200, answer('owner')));
  const view = await render(<Screen />);
  await waitFor(() => expect(view.getByText('Account review required.')).toBeTruthy());
  expect(view.getByText('Requirement unmet')).toBeTruthy();
  expect(view.getByText('Review your account.')).toBeTruthy();
  expect(view.getByText('This pilot is invite-only. Creator payouts are disabled.')).toBeTruthy();
  await fireEvent.press(view.getByText('Appeal this assessment'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/appeals', params: { targetType: 'creator_payout_eligibility', targetId: 'owner' } });
  expect(mockFetch.mock.calls[0][0]).toMatch(/\/api\/creator-economy\/me\/payout-eligibility$/);
});

it('distinguishes a disabled pilot from a retryable failure and refuses another account response', async () => {
  mockFetch.mockResolvedValueOnce(response(200, answer('other'))).mockResolvedValueOnce(response(404, { error: 'feature_disabled' }));
  const view = await render(<Screen />);
  await waitFor(() => expect(view.getByText('Try again')).toBeTruthy());
  expect(view.queryByText('Appeal this assessment')).toBeNull();
  await fireEvent.press(view.getByText('Try again'));
  await waitFor(() => expect(view.getByText('The creator pilot is currently closed.')).toBeTruthy());
});

it('sign-out removes an in-flight assessment', async () => {
  let resolve!: (response: unknown) => void;
  mockFetch.mockReturnValueOnce(new Promise(r => { resolve = r; }));
  const view = await render(<Screen />);
  await waitFor(() => expect(mockFetch).toHaveBeenCalled());
  mockOwner = null;
  await view.rerender(<Screen />);
  await act(async () => { resolve(response(200, answer('owner'))); });
  expect(view.getByText('Sign in to view your checklist.')).toBeTruthy();
  expect(view.queryByText('Appeal this assessment')).toBeNull();
});

it('clears a confirmed creator invitation while another signed-in account loads', async () => {
  const checklist = (owner: string, state: string) => ({
    payoutEligibility: {
      ...answer(owner).payoutEligibility,
      checklist: [{ id: 'invitation', label: 'Creator pilot invitation', state }],
    },
  });
  let finish!: (value: unknown) => void;
  mockFetch.mockResolvedValueOnce(response(200, checklist('owner', 'met')))
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const view = await render(<Screen />);
  await waitFor(() => expect(view.getByText('Confirmed')).toBeTruthy());
  mockOwner = 'neighbor';
  await view.rerender(<Screen />);
  expect(view.queryByText('Confirmed')).toBeNull();
  await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
  await act(async () => { finish(response(200, checklist('neighbor', 'unknown'))); });
  await waitFor(() => expect(view.getByText('Unconfirmed')).toBeTruthy());
  expect(view.queryByText('Confirmed')).toBeNull();
});
