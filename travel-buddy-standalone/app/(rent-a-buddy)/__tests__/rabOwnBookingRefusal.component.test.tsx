/** What an administrator is told when a decision is refused, from the answer of the server to the words on the screen. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

// NOTE: intentional stub — navigation is not under test.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true } }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub — the role redirect is covered by useRequireAdmin's own tests.
jest.mock('../../../src/hooks/useRequireAdmin', () => ({ useRequireAdmin: () => false }));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => 'synthetic-token' }));

import AdminReviews from '../admin/reviews';

const REVIEW = {
  id: 'rv1', booking_id: 'bk-12345678', reviewer_id: 't', reviewee_id: 'b', role: 'traveler', rating: 5, body: 'Great guide', safety_score: 5, communication_score: 5,
  punctuality_score: 4, moderation_status: 'pending_moderation', is_public: false, created_at: '2026-09-29T10:00:00Z',
};
const OWN = 'This is about a booking of your own. Another administrator has to decide it. Nothing was changed.';
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => { if (body === undefined) throw new Error('no body'); return body; } });
let alert: jest.SpyInstance, refusal: unknown;

beforeEach(() => {
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  global.fetch = jest.fn(async (_url: string, init?: { method?: string }) => (init?.method === 'POST' ? answer(403, refusal) : answer(200, { reviews: [REVIEW], total: 1 }))) as never;
});
afterEach(() => jest.restoreAllMocks());

const approve = async (ui: Awaited<ReturnType<typeof render>>) => { await fireEvent.press(await ui.findByTestId('review-approve-rv1', {}, { timeout: 5000 })); };
const reject = async (ui: Awaited<ReturnType<typeof render>>) => {
  await fireEvent.press(await ui.findByTestId('review-reject-rv1', {}, { timeout: 5000 }));
  const buttons = alert.mock.calls.at(-1)![2];
  await act(async () => { buttons[0].onPress(); });
};

for (const [what, decide] of [['approve', approve], ['reject', reject]] as const) {
  it(`${what}: a review of their own booking says that another administrator has to decide`, async () => {
    refusal = { error: 'own_booking', message: 'x' };
    await decide(await render(<AdminReviews />));
    await waitFor(() => expect(alert).toHaveBeenLastCalledWith("That didn't save", OWN));
  });
}

it('any other refusal, also one without a readable body, does not say so', async () => {
  for (const body of [{ error: 'forbidden', message: 'Admin access required' }, undefined, null]) {
    refusal = body;
    alert.mockClear();
    const ui = await render(<AdminReviews />);
    await approve(ui);
    await waitFor(() => expect(alert).toHaveBeenCalled());
    expect(alert.mock.calls.at(-1)![1]).not.toBe(OWN);
    await ui.unmount();
  }
});
