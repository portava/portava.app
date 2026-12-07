import React from 'react';
import { Linking } from 'react-native';
import { render, fireEvent } from '@testing-library/react-native';
import { SandboxPayoutSetup } from '../SandboxPayoutSetup.tsx';

const mockGetUser = jest.fn();
const mockStart = jest.fn();
jest.mock('../../../lib/supabase', () => ({ ...jest.requireActual('../../../lib/supabase'), supabase: { auth: { getUser: () => mockGetUser() } } }));
jest.mock('../../../services/rentABuddy', () => ({ ...jest.requireActual('../../../services/rentABuddy'), startSandboxPayoutOnboarding: (...args: unknown[]) => mockStart(...args) }));

const user = { id: 'buddy', email: 'buddy@example.test', email_confirmed_at: '2026-11-30' };
const setup = async () => {
  const screen = await render(<SandboxPayoutSetup userId="buddy" />);
  await fireEvent.press(screen.getByText('Set up sandbox payouts'));
  return screen;
};
beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user } });
});
afterEach(() => jest.restoreAllMocks());

it('lets a buddy review and cancel without sending an onboarding request', async () => {
  const screen = await setup();
  expect(screen.getByText(/buddy@example.test/)).toBeTruthy();
  expect(screen.queryByText('Share email and continue to Stripe')).toBeNull();
  await fireEvent.press(screen.getByText('United States (USD)'));
  await fireEvent.press(screen.getByText('Cancel'));
  expect(mockStart).not.toHaveBeenCalled();
  expect(screen.queryByText(/buddy@example.test/)).toBeNull();
});

it('sends the reviewed email and selected country only after consent', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  mockStart.mockResolvedValue({ ok: true, data: { onboardingUrl: 'https://connect.stripe.com/setup/test' } });
  const screen = await setup();
  await fireEvent.press(screen.getByText('Japan (JPY)'));
  await fireEvent.press(screen.getByText('Share email and continue to Stripe'));
  expect(mockStart).toHaveBeenCalledWith('JP', 'JPY', user.email);
  expect(open).toHaveBeenCalledWith('https://connect.stripe.com/setup/test');
});

it('requires a fresh review after a verified email change', async () => {
  const screen = await setup();
  await fireEvent.press(screen.getByText('Japan (JPY)'));
  mockGetUser.mockResolvedValue({ data: { user: { ...user, email: 'new@example.test' } } });
  await fireEvent.press(screen.getByText('Share email and continue to Stripe'));
  expect(screen.getByText(/new@example.test/)).toBeTruthy();
  expect(mockStart).not.toHaveBeenCalled();
});
