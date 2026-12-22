/** Trail payments that somebody has to settle: why each is listed, asking to cancel one, closing the case of a paid one, and money that was sent back by hand. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentional stub — expo-router's real module needs a navigator.
jest.mock('expo-router', () => ({
  useFocusEffect: (fn: () => void) => require('react').useEffect(fn, [fn]), router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
}));
// NOTE: the real admin gate and request services run against an observed synthetic session.
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: () => mockToken() }));
jest.mock('../../../src/context/SessionContext.tsx', () => ({ ...jest.requireActual('../../../src/context/SessionContext.tsx'), useSession: () => mockContext }));

import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import AdminTrailPaymentsScreen from '../trail-payments';

const operator = { isAuthed: true, roleLoaded: true, loading: false, role: 'admin', userId: 'operator-A' };
let mockContext: typeof operator = operator;
const mockToken = async () => observedOwnerAccessToken('operator-A', 'initial');
const uid = (n: number) => 'af000000-0000-4000-8000-' + String(n).padStart(12, '0');
const SEEN = 'c'.repeat(64);
const started = { instruction: uid(1), trip: uid(2), request: uid(3), payer: uid(4), provider: 'Test transit', amount: 1200, currency: 'USD', linked: true, over: false, taken: false, capture_started_at: '2026-12-22T10:00:00Z', permission_ended_at: null,
  withdrawal_paused: false, cancel_requested_at: null, operator_case: null, case_closed_ref: null, others_unpaid: false, others_withdrawing: false, blocks_new_fare: false, refund_refused: false, refund_unanswered: false, refund_accepted: false, refund_after_close: false, credit_held: false, credit_short: false, refund_waiting: false, case_open: false, seen: SEEN, returned_twice: false, return_owed: 0, returned_outside: 0, last_verified: { at: '2026-12-22T10:00:00Z', state: 'requires_capture' }, release_tries: 0 };
const paid = { ...started, instruction: uid(5), taken: true, case_open: true, others_unpaid: true, last_verified: { at: '2026-12-22T10:00:00Z', state: 'succeeded' } };
const reply = (status: number, body: unknown) => ({ status, ok: status === 200, headers: { get: () => null }, json: async () => body }) as unknown as Response;
const request = jest.fn<Promise<Response>, [string, RequestInit?]>();
const base = process.env.EXPO_PUBLIC_API_BASE_URL, originalFetch = global.fetch, ROOT = 'https://admin.test/api/admin/trail-payments';
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://admin.test'; global.fetch = request as unknown as typeof fetch; request.mockReset(); mockContext = operator;
  setDiscoveryViewerFromSession('operator-A'); seedObservedOwnerSession('operator-A', 'initial');
});
afterEach(async () => {
  await cleanup(); global.fetch = originalFetch;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
});
const list = (payments: unknown[], next: string | null = null) => request.mockResolvedValueOnce(reply(200, { payments, next }));
const posts = () => request.mock.calls.filter(([, o]) => o?.method === 'POST').map(([url, o]) => [url, JSON.parse(String(o!.body))]);
const twice = (id: string) => act(async () => { void fireEvent.press(screen.getByTestId(id)); void fireEvent.press(screen.getByTestId(id)); });

it('distinguishes an open bank dispute from missing data and a settled dispute', async () => {
  list([{ ...paid, dispute_open: true, return_review: true }, { ...paid, instruction: uid(6) }, { ...paid, instruction: uid(7), dispute_open: false }]);
  await render(<AdminTrailPaymentsScreen />);
  await screen.findByTestId('trail-payment-' + uid(5));
  expect(screen.getByText(/A return was corrected or reversed/)).toBeTruthy();
  expect(screen.getByText(/A bank dispute is open/)).toBeTruthy();
  expect(screen.getByText(/Bank dispute status is unavailable/)).toBeTruthy();
  expect(screen.getAllByText(/Record only money already returned/)).toHaveLength(2);
});

it('says why each payment is listed', async () => {
  list([started, paid, { ...started, instruction: uid(6), capture_started_at: null, withdrawal_paused: true }, { ...paid, instruction: uid(7), others_unpaid: false, blocks_new_fare: true, refund_refused: true, refund_unanswered: true },
    { ...started, instruction: uid(8), capture_started_at: null, permission_ended_at: '2026-12-22T10:00:00Z', over: true }, { ...paid, instruction: uid(9), others_unpaid: false, others_withdrawing: true, case_closed_ref: 'CASE-3' }]);
  await render(<AdminTrailPaymentsScreen />);
  await screen.findByTestId('trail-payment-' + uid(1));
  for (const text of ['The charge was started and has no confirmed outcome', "Paid, and somebody else's share of the fare cannot be paid any more", "The payer asked to withdraw. That is on hold because somebody else's share of the fare was charged or is being charged",
    'Paid, and somebody who shares the fare asked to withdraw. Settle that payment first, then close this case', 'Closed before, case CASE-3',
    'Paid, and a new fare for the same activity waits until this money went back in full', 'The card processor refused a refund', 'A refund was asked for more than an hour ago and has no answer',
    'The permission ended, and the hold is not confirmed as released', 'The trip, the review or its terms have ended, so it cannot be charged any more']) expect(screen.getByText(text)).toBeTruthy();
  expect([screen.getAllByText('Ask to cancel').length, screen.getAllByText('Close case').length]).toEqual([3, 2]);
  expect(screen.queryByTestId('trail-payment-act-' + uid(9))).toBeNull();
  expect(screen.getAllByText(/^The refund may still go through\./)).toHaveLength(1);
});

it('closes the case of a paid one once, under a reference, and reads the list again', async () => {
  list([paid]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  for (const bad of ['', 'x', 'two words']) { await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), bad); await twice('trail-payment-act-' + uid(5)); }
  expect(posts()).toEqual([]);
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), ' CASE-9 ');
  request.mockResolvedValueOnce(reply(200, { closed: true })); list([]);
  await twice('trail-payment-act-' + uid(5));
  expect(await screen.findByText('The case is closed. No money moved.')).toBeTruthy();
  expect(await screen.findByTestId('trail-payments-empty')).toBeTruthy();
  expect(posts()).toEqual([[`${ROOT}/${uid(5)}/close`, { case: 'CASE-9', seen: SEEN }]]);
});

it.each([['canceled', /^The card processor confirmed it: the payment is cancelled/], ['captured', /^This payment was charged before it could be cancelled/], ['withdrawn', /never sent to the card processor/], ['reconciling', /not confirmed as cancelled/]])('a request to cancel that the processor answers with %s is called no more than that', async (state, text) => {
  list([started]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(1));
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(1)), 'CASE-1');
  request.mockResolvedValueOnce(reply(200, { state })); list([started]);
  await twice('trail-payment-act-' + uid(1));
  expect(await screen.findByText(text)).toBeTruthy();
  expect(posts()).toEqual([[`${ROOT}/${uid(1)}/cancel`, { case: 'CASE-1' }]]);
});

it('a refusal or a lost answer is not called done, and the list is read again', async () => {
  for (const [answer, says] of [[reply(409, { error: 'conflict', message: 'Do not send the money back yourself.' }), 'Not confirmed: Do not send the money back yourself.'], [reply(200, {}), /^Not confirmed: /]] as const) {
    list([paid]); const view = await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
    await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9');
    request.mockResolvedValueOnce(answer); list([paid]);
    await twice('trail-payment-act-' + uid(5));
    expect(await screen.findByText(says)).toBeTruthy();
    expect(await screen.findByTestId('trail-payment-' + uid(5))).toBeTruthy();
    await view.unmount();
  }
});

it('reads further pages, and says so when the list failed or cannot be verified', async () => {
  list([started], uid(1)); const view = await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payments-more');
  list([paid]); await fireEvent.press(screen.getByTestId('trail-payments-more'));
  await screen.findByTestId('trail-payment-' + uid(5)); expect(screen.getByTestId('trail-payment-' + uid(1))).toBeTruthy();
  expect(request.mock.calls.map(([url]) => url)).toEqual([ROOT, `${ROOT}?after=${uid(1)}`]);
  await view.unmount();
  for (const bad of [reply(503, { message: 'later' }), reply(200, {}), reply(200, { payments: [{ ...paid, others_unpaid: undefined }], next: null })]) {
    request.mockResolvedValueOnce(bad); const again = await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payments-error');
    expect(screen.queryByTestId('trail-payments-empty')).toBeNull(); await again.unmount();
  }
});

it('records money that was sent back by hand once, and says what still has to go back', async () => {
  const owed = { ...paid, case_open: false, others_unpaid: false, return_owed: 600, returned_outside: 100, case_closed_ref: 'CASE-1' }, amount = 'trail-payment-amount-' + uid(5), press = 'trail-payment-record-' + uid(5);
  list([owed]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  for (const text of ['The case is closed, and money still has to go back to the payer', 'USD 6.00 still has to go back to the payer.', 'USD 1.00 is on record as sent back by hand.']) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.queryByTestId('trail-payment-act-' + uid(5))).toBeNull();
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9');
  for (const bad of ['', '0', '-1', '1.234', '12.01', 'all']) { await fireEvent.changeText(screen.getByTestId(amount), bad); await twice(press); }
  expect(posts()).toEqual([]);
  // The answer is lost, and the same money is sent again: it is the same entry.
  await fireEvent.changeText(screen.getByTestId(amount), '4.5');
  request.mockResolvedValueOnce(reply(200, {})); list([owed]); await twice(press);
  expect(await screen.findByText(/^Not confirmed: /)).toBeTruthy();
  await screen.findByTestId(press);
  request.mockImplementationOnce(async (_url, o) => reply(200, { entry: JSON.parse(String(o!.body)).entry, owed: 150 })); list([{ ...owed, return_owed: 150 }]); await twice(press);
  expect(await screen.findByText('Recorded: USD 4.50 was sent back by hand. USD 1.50 still has to go back to the payer.')).toBeTruthy();
  // Once more, on purpose: another entry, and the server says that the first one counts.
  await screen.findByTestId(press);
  request.mockResolvedValueOnce(reply(200, { entry: uid(30), owed: 150 })); list([{ ...owed, return_owed: 150 }]); await twice(press);
  expect(await screen.findByText(/^USD 4\.50 was on record under this case already, and counts once\./)).toBeTruthy();
  const sent = posts() as [string, { entry: string }][];
  expect(sent).toHaveLength(3); expect(sent[0]).toEqual(sent[1]); expect(sent[2][1].entry).not.toBe(sent[1][1].entry);
  expect(sent[0]).toEqual([`${ROOT}/${uid(5)}/returns`, { case: 'CASE-9', amount_minor: 450, entry: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/) }]);
});

it('says what a held credit waits for, and records that nothing was sent back by hand', async () => {
  const held = { ...paid, case_open: true, others_unpaid: false, credit_held: true, return_owed: 600, case_closed_ref: 'CASE-1' }, nothing = 'trail-payment-nothing-' + uid(5);
  list([held]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  expect(screen.getByText(/^The carrier credited money after the case was closed, or after money was sent back by hand\./)).toBeTruthy();
  await twice(nothing); expect(posts()).toEqual([]);
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9');
  request.mockImplementationOnce(async (_url, o) => reply(200, { entry: JSON.parse(String(o!.body)).entry, owed: 0 })); list([]); await twice(nothing);
  expect(await screen.findByText('Recorded: nothing was sent back by hand. The payer can ask for the refund now.')).toBeTruthy();
  expect(posts()).toEqual([[`${ROOT}/${uid(5)}/returns`, { case: 'CASE-9', amount_minor: 0, entry: expect.any(String) }]]);
});

it('warns while a refund may be on its way, and does not offer to close the case then', async () => {
  const row = { ...paid, others_unpaid: false };
  list([{ ...row, refund_unanswered: true, refund_waiting: true }, { ...row, instruction: uid(7), refund_accepted: true }, { ...row, instruction: uid(8), refund_after_close: true, case_closed_ref: 'CASE-1' }, { ...row, instruction: uid(9), credit_short: true, return_owed: 400 }]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  for (const text of [/may be on its way\. Do not send the money yourself\. The case can be closed later/, 'The card processor accepted a refund more than an hour ago and has not said how it ended', /^The card processor took a refund up after the case was closed/, /^A part of what the carrier credited was sent back by hand/]) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getAllByText(/^Do not send this money yourself: the refund is at the card processor/)).toHaveLength(2);
  expect(screen.queryByTestId('trail-payment-act-' + uid(5))).toBeNull(); expect(screen.getByTestId('trail-payment-act-' + uid(7))).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(9)), '4.01'); expect(screen.getByText('This is more than what still has to go back.')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(9)), '4'); expect(screen.queryByText('This is more than what still has to go back.')).toBeNull();
});

it('shows every entry, corrects a wrong one, and offers nothing for a payment that went back twice', async () => {
  const entry = { entry: uid(31), instruction: uid(5), trip: uid(2), payer: uid(4), provider: 'Test transit', amount: 600, currency: 'USD', case: 'CASE-9', recorded_at: '2026-12-22T10:00:00Z', corrected_at: null, corrected_case: null };
  const old = { ...entry, entry: uid(32), corrected_at: '2026-12-22T11:00:00Z', corrected_case: 'CASE-10' };
  list([{ ...paid, others_unpaid: false, returned_twice: true, returned_outside: 600 }]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  expect(screen.getByText(/^The money went back twice/)).toBeTruthy(); expect(screen.queryByTestId('trail-payment-record-' + uid(5))).toBeNull(); expect(screen.getByTestId('trail-payment-act-' + uid(5))).toBeTruthy();
  request.mockResolvedValueOnce(reply(200, { returns: [entry], next: uid(31) })); await fireEvent.press(screen.getByTestId('trail-returns-show')); await screen.findByTestId('trail-return-' + uid(31));
  request.mockResolvedValueOnce(reply(200, { returns: [old], next: null })); await fireEvent.press(screen.getByTestId('trail-returns-more')); await screen.findByTestId('trail-return-' + uid(32));
  expect(screen.getByText(/case CASE-10\. It counts no longer\.$/)).toBeTruthy(); expect(screen.queryByTestId('trail-return-correct-' + uid(32))).toBeNull();
  await twice('trail-return-correct-' + uid(31)); expect(posts()).toEqual([]);
  await fireEvent.changeText(screen.getByTestId('trail-return-case-' + uid(31)), 'CASE-11');
  request.mockResolvedValueOnce(reply(200, { corrected: true, owed: 600 })); list([paid]); await twice('trail-return-correct-' + uid(31));
  expect(await screen.findByText('The entry is corrected and counts no longer. USD 6.00 still has to go back to the payer.')).toBeTruthy();
  expect(posts()).toEqual([[`${ROOT}/returns/${uid(31)}/correct`, { case: 'CASE-11' }]]);
  expect(request.mock.calls.map(([url]) => url).filter((url) => /returns(\?|$)/.test(url))).toEqual([`${ROOT}/returns`, `${ROOT}/returns?before=${uid(31)}`]);
});

it('shows nothing to anybody but an administrator', async () => {
  mockContext = { ...operator, role: 'user' }; await render(<AdminTrailPaymentsScreen />); await act(async () => {});
  expect(screen.queryByText('Trail payments')).toBeNull(); expect(request).not.toHaveBeenCalled();
});
