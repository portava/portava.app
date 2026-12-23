/**
 * Emergency contacts that cannot be read are not "No emergency contacts yet".
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import EmergencyContacts from '../emergency-contacts.tsx';
import { listEmergencyContacts } from '../../../../src/services/emergencyContacts.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the page reads the list for a signed-in person only.
jest.mock('../../../../src/context/SessionContext', () => ({
  useSession: () => ({ isAuthed: true, configured: true, userId: 'me' }),
}));
// NOTE: intentionally exhaustive — the service only needs a token here.
jest.mock('../../../../src/services/apiToken', () => ({ freshToken: async () => 'token' }));

const NONE = 'No emergency contacts yet';
const FAILED = 'Your emergency contacts could not be loaded. Nothing you saved was changed.';
const ANA = {
  id: 'c1', label: 'Sister', name: 'Ana', phone: '+351 900 000 000', email: null, notifyMethod: 'in_app', sortOrder: 0,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;
const notJson = () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as unknown as Response;

const realFetch = globalThis.fetch;
const origin = process.env.EXPO_PUBLIC_API_BASE_URL;
const call = jest.fn();
beforeEach(() => {
  call.mockReset();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  globalThis.fetch = call as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  if (origin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = origin;
});

describe('the emergency contacts page', () => {
  it.each([
    ['no connection', () => call.mockRejectedValueOnce(new TypeError('Failed to fetch'))],
    ['a server in trouble', () => call.mockResolvedValueOnce(answer(503, { error: 'db_unavailable', message: 'x' }))],
    ['an answer that is not JSON', () => call.mockResolvedValueOnce(notJson())],
    ['an answer without the list', () => call.mockResolvedValueOnce(answer(200, { ok: true }))],
  ])('says so after %s, and shows the contacts once a retry worked', async (_how, fail) => {
    fail();
    call.mockResolvedValue(answer(200, { contacts: [ANA] }));
    await render(<EmergencyContacts />);
    await screen.findByText(FAILED);
    expect(screen.queryByText(NONE)).toBeNull();

    await fireEvent.press(screen.getByText('Try again'));
    await screen.findByText('Ana');
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it('CONTROL: a list that was read and is empty says that there are none', async () => {
    call.mockResolvedValue(answer(200, { contacts: [] }));
    await render(<EmergencyContacts />);
    await screen.findByText(NONE);
    expect(call).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it('a contact that was not saved is told in words, never with the server code', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    call.mockResolvedValueOnce(answer(200, { contacts: [] }));
    await render(<EmergencyContacts />);
    await screen.findByText(NONE);
    call.mockResolvedValue(answer(500, { error: 'db_error', message: 'relation x' }));
    await fireEvent.press(screen.getByText('Add a contact'));
    await fireEvent.changeText(screen.getByPlaceholderText('Full name'), 'Ana');
    await fireEvent.press(screen.getByText('Save'));
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(JSON.stringify(alert.mock.calls)).not.toMatch(/db_error|relation|network_error/);
    alert.mockRestore();
  });
});

it('the service never answers an unread list as an empty one', async () => {
  call.mockResolvedValueOnce(answer(200, { contacts: [ANA] }));
  expect(await listEmergencyContacts()).toEqual({ contacts: [ANA] });
  call.mockResolvedValueOnce(answer(200, { contacts: [] }));
  expect(await listEmergencyContacts()).toEqual({ contacts: [] });
  call.mockResolvedValueOnce(notJson());
  expect((await listEmergencyContacts()).error).toBeTruthy();
  call.mockResolvedValueOnce(answer(200, {}));
  expect((await listEmergencyContacts()).error).toBeTruthy();
});
