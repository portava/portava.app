/** The beta access tab says when an invitation or its removal was refused, and keeps what was typed (owner, 2026-12-23: nobody invites themselves). */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AdminRolloutDashboard from '../admin/rollout';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), canGoBack: () => true },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useRequireAdmin', () => ({
  ...jest.requireActual('../../../src/hooks/useRequireAdmin'),
  useRequireAdmin: jest.fn(),
}));
jest.mock('../../../src/lib/supabase', () => ({
  ...jest.requireActual('../../../src/lib/supabase'),
  supabase: { auth: { getSession: jest.fn(async () => ({ data: { session: { access_token: 'tok' } } })) } },
}));

const OWN = 'This is about your own Buddy profile or account. Another administrator has to decide it. Nothing was changed.';
let decision: { ok: boolean; status: number; body: unknown };
let alert: jest.SpyInstance;
const realFetch = global.fetch;

beforeEach(() => {
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  global.fetch = jest.fn(async (url: string, opts?: RequestInit) => {
    const answer = opts?.method === 'POST' ? decision
      : { ok: true, status: 200, body: String(url).includes('/beta-access') ? { betaAccess: [{ id: 'a1', user_id: 'someone', city: 'Testville', access_type: 'invited', status: 'active' }] } : { cities: [] } };
    return { ok: answer.ok, status: answer.status, json: async () => answer.body };
  }) as never;
});
afterEach(() => { alert.mockRestore(); global.fetch = realFetch; });

async function invite() {
  await render(<AdminRolloutDashboard />);
  await fireEvent.press(await screen.findByText('Beta'));
  await fireEvent.changeText(await screen.findByPlaceholderText('User ID'), 'me');
  await fireEvent.changeText(screen.getByPlaceholderText('City'), 'Testville');
  await fireEvent.press(screen.getByText('Grant Access'));
}

it('a refused invitation is shown with its reason, and what was typed stays', async () => {
  decision = { ok: false, status: 403, body: { error: 'own_buddy_profile', message: OWN } };
  await invite();
  await waitFor(() => expect(alert).toHaveBeenCalledWith('Not granted', OWN));
  expect(screen.getByDisplayValue('me')).toBeTruthy();
});

it('an invitation that was made clears the form without a message', async () => {
  decision = { ok: true, status: 201, body: {} };
  await invite();
  await waitFor(() => expect(screen.queryByDisplayValue('me')).toBeNull());
  expect(alert).not.toHaveBeenCalled();
});

it('a removal that failed is not shown as made', async () => {
  decision = { ok: false, status: 500, body: { error: 'db_error', message: 'It could not be saved.' } };
  await render(<AdminRolloutDashboard />);
  await fireEvent.press(await screen.findByText('Beta'));
  await fireEvent.press(await screen.findByText('Revoke'));
  await alert.mock.calls[0][2].find((b: { text: string }) => b.text === 'Revoke').onPress();
  await waitFor(() => expect(alert).toHaveBeenLastCalledWith('Not revoked', 'It could not be saved.'));
});
