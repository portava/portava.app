/** What an administrator sees when a decision about their own Buddy profile is refused: why, and not the change as if it had been made. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

// NOTE: intentional stub — navigation is not under test.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true } }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub — the role redirect is covered by useRequireAdmin's own tests.
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ useRequireAdmin: () => false }));
// NOTE: intentional stub — the switch has its own tests.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: true, loading: false }) }));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => 'synthetic-token' }));

import AdminApplications from '../admin/applications';
import AdminBuddies from '../admin/buddies';

const BUDDY = { id: 'bp1', userId: 'me', displayName: 'Synthetic Buddy', city: 'Testville', country: null, categories: ['food', 'museums'], status: 'active', adminStatus: 'active',
  buddyLevel: 'standard', featured: false, averageRating: null, reviewCount: 0, completedBookings: 0, verified: false, riskHold: false, createdAt: '2026-09-29T10:00:00Z' };
const APPLICATION = { id: 'ap1', userId: 'me', status: 'pending', city: 'Testville', country: null, categories: ['food'], languages: [], motivation: null, displayName: null, bio: null,
  hourlyRateUsd: null, availability: [], zones: [], socialLinks: {}, policyAccepted: true, reviewNotes: null, reviewedAt: null, createdAt: '2026-09-29T10:00:00Z', updatedAt: '2026-09-29T10:00:00Z' };
const OWN = 'This is about your own Buddy profile or account. Another administrator has to decide it. Nothing was changed.';
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
let alert: jest.SpyInstance, decision: [number, unknown];
const refused: [number, unknown] = [403, { error: 'own_buddy_profile', message: 'x' }], made: [number, unknown] = [200, { ok: true }];
const sent = () => (global.fetch as jest.Mock).mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([url, init]) => [String(url).replace(/^.*\/admin\//, ''), JSON.parse(init.body)]);

beforeEach(() => {
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  global.fetch = jest.fn(async (_url: string, init?: { method?: string }) =>
    (init?.method === 'PATCH' ? answer(...decision) : answer(200, { buddies: [BUDDY], applications: [APPLICATION], total: 1 }))) as never;
});
afterEach(() => jest.restoreAllMocks());

const slow = { timeout: 5000 };
type Ui = Awaited<ReturnType<typeof render>>;
const openBuddy = async (): Promise<Ui> => { const ui = await render(<AdminBuddies />); await fireEvent.press(await ui.findByText('Synthetic Buddy', {}, slow)); await ui.findByLabelText('Remove museums', {}, slow); return ui; };
const openApplication = async (): Promise<Ui> => { const ui = await render(<AdminApplications />); await fireEvent.press(await ui.findByLabelText('View application', {}, slow)); await ui.findByText('Suspend', {}, slow); return ui; };

it('a category that was not taken away stays, and goes when it was', async () => {
  decision = refused;
  const ui = await openBuddy();
  await fireEvent.press(ui.getByLabelText('Remove museums'));
  await waitFor(() => expect(alert).toHaveBeenLastCalledWith('There was a problem', OWN));
  expect(ui.getByLabelText('Remove museums')).toBeTruthy();
  decision = made;
  alert.mockClear();
  await fireEvent.press(ui.getByLabelText('Remove museums'));
  await waitFor(() => expect(ui.queryByLabelText('Remove museums')).toBeNull());
  expect(alert).not.toHaveBeenCalled();
  expect(sent()).toEqual(Array(2).fill(['buddies/bp1/categories', { categories: ['food'] }]));
});

it('a level that was not set says why', async () => {
  decision = refused;
  const ui = await openBuddy();
  await fireEvent.press(ui.getAllByText('Elite').at(-1)!);
  await waitFor(() => expect(alert).toHaveBeenLastCalledWith('There was a problem', OWN));
  expect(sent()).toEqual([['buddies/bp1/level', { level: 'elite' }]]);
});

for (const what of ['suspended'] as const) { // "Limit" was taken away: it limited nothing
  // The button asks first, by name, and sends nothing before the answer.
  const press = async (ui: Ui) => {
    const before = sent().length;
    await fireEvent.press(ui.getByText('Suspend'));
    const [title, words, buttons] = alert.mock.calls.at(-1)!;
    expect([title, words]).toEqual(['Suspend this application?', expect.stringMatching(/^The Buddy page of .+ in .+ is closed at once, until an administrator reactivates it\. The application is marked as suspended\.$/)]);
    expect(sent()).toHaveLength(before);
    expect(buttons!.map((button: { text: string; style: string }) => [button.text, button.style])).toEqual([['Cancel', 'cancel'], ['Suspend', 'destructive']]);
    await act(async () => { buttons![1]!.onPress!(); });
  };
  it(`an application that was not ${what} stays open and says why, and closes when it was`, async () => {
    decision = refused;
    const ui = await openApplication();
    await press(ui);
    await waitFor(() => expect(alert).toHaveBeenLastCalledWith('There was a problem', OWN));
    expect(ui.getByText('Suspend')).toBeTruthy();
    decision = made;
    await press(ui);
    await waitFor(() => expect(ui.queryByText('Suspend')).toBeNull());
    expect(sent()).toEqual(Array(2).fill(['applications/ap1', { adminStatus: what }]));
  });
}

it('a category that was taken away does not come back when the same Buddy is opened again', async () => {
  decision = made;
  const ui = await openBuddy();
  await fireEvent.press(ui.getAllByText('Elite').at(-1)!);
  await waitFor(() => expect(sent()).toHaveLength(1));
  await fireEvent.press(await ui.findByLabelText('Remove museums', {}, slow));
  await waitFor(() => expect(ui.queryByLabelText('Remove museums')).toBeNull());
  await fireEvent.press(ui.getByText('Close'));
  await fireEvent.press(ui.getByText('Synthetic Buddy'));
  await fireEvent.press(await ui.findByLabelText('Remove food', {}, slow));
  expect(ui.queryByLabelText('Remove museums')).toBeNull();
  await waitFor(() => expect(sent().at(-1)).toEqual(['buddies/bp1/categories', { categories: [] }]));
});

it('a refused layover category says why, and any other refusal does not', async () => {
  decision = [403, { error: 'layover_specialist_disabled', message: 'x' }];
  const ui = await openBuddy();
  await fireEvent.press(ui.getByLabelText('Remove museums'));
  await waitFor(() => expect(alert).toHaveBeenLastCalledWith('There was a problem', 'Layover specialist bookings are not open here yet.'));
  decision = [403, { error: 'forbidden', message: 'x' }];
  await fireEvent.press(ui.getByLabelText('Remove museums'));
  await waitFor(() => expect(alert).toHaveBeenLastCalledWith('There was a problem', 'Failed'));
});
