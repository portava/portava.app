/** Trail payments that somebody has to settle: why each is listed, finding one, asking to cancel one, closing the case of a paid one, credits that go back by themselves or are taken over, and money that was sent back by hand. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { dayTime } from '../../../src/lib/dateTime/dayTime';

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
  withdrawal_paused: false, cancel_requested_at: null, operator_case: null, case_closed_ref: null, others_unpaid: false, others_withdrawing: false, blocks_new_fare: false, refund_refused: false, refund_unanswered: false, refund_accepted: false, refund_after_close: false, credit_held: false, credit_short: false, credit_changed: false, refund_ended: false, refund_waiting: false, case_open: false, seen: SEEN, returned_twice: false, return_owed: 0, returned_outside: 0,
  dispute_open: false, bank_after_return: false, refund_after_return: false, return_corrected: false, refund_undone: false, by_hand: 0, payer_can_take: 0, with_processor: 0, case_by_hand: 0, promise_void: 0, promise_other: 0, unclaimed: 0, left: 1200, bank_returned: 0, refunded_directly: 0, refunds: [], maybe_replaced: [], last_verified: { at: '2026-12-22T10:00:00Z', state: 'requires_capture' }, release_tries: 0 };
const paid = { ...started, instruction: uid(5), taken: true, case_open: true, others_unpaid: true, last_verified: { at: '2026-12-22T10:00:00Z', state: 'succeeded' } };
/** One refund as the server lists it. */
const refund = (credit: string, amount: number, state: string, more: object = {}) => ({ credit, amount, state, sent: 0, owes: ['refused', 'undone', 'ended', 'held', 'offered', 'short'].includes(state) ? amount : 0, same_as: null, asks: state === 'held' ? 'new' : null, guess: false, ...more });
/** What the server says of a credit that its payer did not ask for. An older one says nothing (`by_itself` is missing in the payments above). */
const alone = (credit: string, amount: number, how: string, more: object = {}) => ({ credit, amount, how, from: null, case: null, since: null, ...more });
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

it('refuses to offer a payment action when the bank dispute status is absent', async () => {
  list([{ ...paid, dispute_open: undefined }]);
  await render(<AdminTrailPaymentsScreen />);
  expect(await screen.findByText('The list could not be verified.')).toBeTruthy();
  expect(screen.queryByTestId('trail-payment-act-' + uid(5))).toBeNull();
});

it('says why each payment is listed', async () => {
  list([started, paid, { ...started, instruction: uid(6), capture_started_at: null, withdrawal_paused: true }, { ...paid, instruction: uid(7), others_unpaid: false, blocks_new_fare: true, refund_refused: true, refund_unanswered: true },
    { ...started, instruction: uid(8), capture_started_at: null, permission_ended_at: '2026-12-22T10:00:00Z', over: true }, { ...paid, instruction: uid(9), others_unpaid: false, others_withdrawing: true, case_closed_ref: 'CASE-3' }]);
  await render(<AdminTrailPaymentsScreen />);
  await screen.findByTestId('trail-payment-' + uid(1));
  for (const text of ['The charge was started and has no confirmed outcome', "Paid, and somebody else's share of the fare cannot be paid any more", "The payer asked to withdraw. That is on hold because somebody else's share of the fare was charged or is being charged",
    'Paid, and somebody who shares the fare asked to withdraw. Settle that payment first, then close this case', 'Closed before, case CASE-3',
    'Paid, and a new fare for the same activity waits until this money went back in full', 'The card processor refused a refund, or took one back that had gone through', 'A refund was asked for more than an hour ago and has no answer',
    'The permission ended, and the hold is not confirmed as released', 'The trip, the review or its terms have ended, so it cannot be charged any more']) expect(screen.getByText(text)).toBeTruthy();
  expect([screen.getAllByText('Ask to cancel').length, screen.getAllByText('Close case. I send no money').length]).toEqual([3, 2]);
  expect(screen.queryByTestId('trail-payment-act-' + uid(9))).toBeNull();
  expect(screen.getAllByText(/^Close the case before you send this money back yourself\./)).toHaveLength(1);
});

it('closes the case of a paid one once, under a reference, and reads the list again', async () => {
  list([paid]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  for (const bad of ['', 'x', 'two words']) { await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), bad); await twice('trail-payment-act-' + uid(5)); }
  expect(posts()).toEqual([]);
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), ' CASE-9 ');
  request.mockResolvedValueOnce(reply(200, { closed: true })); list([]);
  await twice('trail-payment-act-' + uid(5));
  expect(await screen.findByText('The case is closed as CASE-9. No money moved. You find this payment again under CASE-9.')).toBeTruthy();
  expect(await screen.findByTestId('trail-payments-empty')).toBeTruthy();
  expect(posts()).toEqual([[`${ROOT}/${uid(5)}/close`, { case: 'CASE-9', seen: SEEN, by_hand_minor: 0 }]]);
});

it('whoever closes a case says how much they send, and the next one reads that before they send it as well', async () => {
  const promised = { ...paid, case_open: false, others_unpaid: false, return_owed: 600, by_hand: 600, case_by_hand: 600, case_closed_ref: 'CASE-9' }, promise = 'trail-payment-promise-' + uid(5);
  list([paid]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9'); await twice(promise); expect(posts()).toEqual([]);
  await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(5)), '6');
  request.mockResolvedValueOnce(reply(200, { closed: true })); list([promised]); await twice(promise);
  expect(await screen.findByText('The case is closed as CASE-9. No money moved. Send USD 6.00 now, and record it here afterwards. Until then it stays on the list.')).toBeTruthy();
  expect(await screen.findByText('Case CASE-9 said that it sends USD 6.00, and that is not on record yet. If that was not you, ask before you send anything.')).toBeTruthy();
  // They send less, or nothing.
  await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(5)), '2.5'); request.mockResolvedValueOnce(reply(200, { closed: true })); list([promised]);
  await fireEvent.press(screen.getByText('Case CASE-9 sends this amount instead')); await screen.findByText('Case CASE-9 sends no more money');
  request.mockResolvedValueOnce(reply(200, { closed: true })); list([]); await fireEvent.press(screen.getByText('Case CASE-9 sends no more money')); await screen.findByTestId('trail-payments-empty');
  expect(posts().map(([, body]) => body)).toEqual([600, 250, 0].map((by_hand_minor) => ({ case: 'CASE-9', seen: SEEN, by_hand_minor })));
});

it('finds a payment that has left the list, by its number or a case, and goes on showing that one until the operator goes back', async () => {
  const settled = { ...paid, case_open: false, others_unpaid: false, case_closed_ref: 'CASE-9' }, find = 'trail-payments-find';
  list([]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payments-empty');
  await fireEvent.changeText(screen.getByTestId('trail-payments-word'), ' ab '); await twice(find); expect(request).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(screen.getByTestId('trail-payments-word'), ' CASE-9/a b ');
  request.mockResolvedValueOnce(reply(200, { payments: [settled] })); await fireEvent.press(screen.getByTestId(find));
  await screen.findByTestId('trail-payment-' + uid(5));
  for (const text of ['Nobody has to settle this payment now.', 'Closed before, case CASE-9', /^Shown is what was found for “CASE-9\/a b”/]) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.queryByTestId('trail-payment-act-' + uid(5))).toBeNull();
  // Money that was sent for it can still be recorded, and the same payment is read again.
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9'); await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(5)), '6');
  request.mockResolvedValueOnce(reply(200, { entry: uid(30), owed: 0 })); request.mockResolvedValueOnce(reply(200, { payments: [{ ...settled, returned_outside: 600 }] })); await twice('trail-payment-record-' + uid(5));
  expect(await screen.findByText('USD 6.00 is on record as sent back by hand.')).toBeTruthy();
  request.mockResolvedValueOnce(reply(200, { payments: [], payers: true })); await fireEvent.press(screen.getByTestId(find)); expect(await screen.findByText(/^No payment was found\. The number, the payer's id or the case has to be complete/)).toBeTruthy();
  list([paid]); await fireEvent.press(screen.getByTestId('trail-payments-back')); await screen.findByTestId('trail-payment-' + uid(5)); expect(screen.queryByTestId('trail-payments-back')).toBeNull();
  const looked = `${ROOT}/find?word=CASE-9%2Fa%20b`; expect(request.mock.calls.filter(([, o]) => o?.method !== 'POST').map(([url]) => url)).toEqual([ROOT, looked, looked, looked, ROOT]);
  request.mockResolvedValueOnce(reply(200, { payments: [{ ...paid, left: undefined }] })); await fireEvent.changeText(screen.getByTestId('trail-payments-word'), 'CASE-9'); await fireEvent.press(screen.getByTestId(find));
  await screen.findByTestId('trail-payments-error'); expect(screen.queryByTestId('trail-payments-empty')).toBeNull();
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

it('continues past closed payments without claiming the list is empty', async () => {
  list([], uid(1)); list([], uid(2)); list([paid]);
  const view = await render(<AdminTrailPaymentsScreen />);
  await screen.findByTestId('trail-payment-' + uid(5));
  expect(screen.queryByTestId('trail-payments-empty')).toBeNull();
  expect(request.mock.calls.map(([url]) => url)).toEqual([ROOT, `${ROOT}?after=${uid(1)}`, `${ROOT}?after=${uid(2)}`]);
  await view.unmount();
});

it('stops on a repeated scan cursor without treating a partial list as complete', async () => {
  list([], uid(1)); list([], uid(1));
  const view = await render(<AdminTrailPaymentsScreen />);
  await screen.findByTestId('trail-payments-error');
  expect(screen.queryByTestId('trail-payments-empty')).toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  await view.unmount();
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
  const owed = { ...paid, case_open: false, others_unpaid: false, return_owed: 600, by_hand: 600, returned_outside: 100, case_closed_ref: 'CASE-1' }, amount = 'trail-payment-amount-' + uid(5), press = 'trail-payment-record-' + uid(5);
  list([owed]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  for (const text of ['The case is closed, and money still has to go back to the payer', 'USD 6.00 still has to go back to the payer.', 'USD 6.00 of it has to be sent back by hand.', 'USD 1.00 is on record as sent back by hand.']) expect(screen.getByText(text)).toBeTruthy();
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

it('asks what a refund is where that is not known, and records an amount for one of them or for something else', async () => {
  const refunds = [refund('credit-a', 600, 'refused'), refund('credit-b', 600, 'held'), refund('credit-c', 100, 'done'), refund('credit-d', 700, 'replaced', { same_as: 'credit-a', sent: 200 }), refund('credit-e', 700, 'short', { owes: 300 }), refund('credit-f', 600, 'accepted')];
  const row = { ...paid, others_unpaid: false, refund_refused: true, credit_held: true, return_owed: 600, returned_outside: 600, case_closed_ref: 'CASE-1', refunds, maybe_replaced: ['credit-a'] };
  const on = (name: string) => `trail-refund-${name}-${uid(5)}`, record = 'trail-payment-record-', id = (name: string) => screen.queryByTestId(on(name));
  list([row]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  for (const text of ['A refund or credit waits for your answer below. Until then nobody sends it, and the payer cannot take it', 'Refund 1: USD 6.00 was refused by the card processor', 'Refund 2: USD 6.00 was credited by the carrier and waits for your answer', 'Refund 3: USD 1.00 went through',
    /^Refund 4: USD 7\.00 is no further money/, 'It is the same money as refund 1.', 'USD 2.00 was sent by hand for it.', 'USD 3.00 of it still has to go back.', /^A later refund may be the same money as refund 1\./, /^The carrier credited this after somebody had settled something here\./]) expect(screen.getByText(text)).toBeTruthy();
  // What it is can be said about the one that asks, and about the one that another may stand for. Money without a name is no answer about the second.
  expect(['new-1', 'new-2', 'new-3', 'new-5', 'sent-1', 'sent-2', 'sent-5'].map((name) => !!id(name))).toEqual([true, true, false, false, false, true, false]);
  // Two with the same amount once, two with other amounts both ways round, nothing about one that is the same as another one already, nor from one that is on its way.
  const pairs = [1, 2, 3, 4, 5, 6].flatMap((n) => [1, 2, 3, 4, 5, 6].filter((m) => id(`same-${n}-${m}`)).map((m) => `${n}-${m}`));
  expect(pairs).toEqual(['1-3', '1-5', '1-6', '2-1', '2-3', '2-5', '2-6', '3-1', '3-2', '3-5', '5-1', '5-2', '5-3', '5-6']);
  for (const text of ['Refund 2 is the same money as refund 1', 'Refund 5 is the same money as refund 1, and USD 6.00 is the right amount', 'Refund 1 is the same money as refund 5, and USD 7.00 is the right amount']) expect(screen.getByText(text)).toBeTruthy();
  await twice(on('new-2')); expect(posts()).toEqual([]);
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9');
  const answers = [['new-2', 600, 'Recorded: it is money of its own, and none of what went back was for it. USD 6.00 still has to go back to the payer.'], ['sent-2', 0, 'Recorded: it is the same money, and does not go back a second time. Nothing more has to go back for a refund.'],
    ['same-2-1', 0, /^Recorded: it is the same money/], ['same-1-5', 600, /^Recorded: it is the same money, and does not go back a second time\. USD 6\.00/]] as const;
  for (const [name, owed, text] of answers) {
    request.mockImplementationOnce(async (_url, o) => reply(200, { entry: JSON.parse(String(o!.body)).entry, owed })); list([row]); await twice(on(name)); expect(await screen.findByText(text)).toBeTruthy(); await screen.findByTestId(on('new-2'));
  }
  // An amount is for one of them, or for something else, also when there is only one.
  await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(5)), '6'); expect(screen.queryByTestId(`${record}4-${uid(5)}`)).toBeNull();
  for (const press of [`${record}1-${uid(5)}`, record + uid(5)]) { request.mockImplementationOnce(async (_url, o) => reply(200, { entry: JSON.parse(String(o!.body)).entry, owed: 0 })); list([row]); await twice(press); await screen.findByText(/^Recorded: USD 6\.00 was sent back by hand/); await screen.findByTestId(on('new-2')); }
  const by = { case: 'CASE-9', entry: expect.any(String) }, returns = `${ROOT}/${uid(5)}/returns`, same = `${ROOT}/${uid(5)}/replaced`; expect(posts()).toEqual([[returns, { ...by, amount_minor: 0, credit: 'credit-b' }], [same, { ...by, credit: 'credit-b', same_as: null }],
    [same, { ...by, credit: 'credit-b', same_as: 'credit-a' }], [same, { ...by, credit: 'credit-a', same_as: 'credit-e' }], [returns, { ...by, amount_minor: 600, credit: 'credit-a' }], [returns, { ...by, amount_minor: 600, credit: null }]]);
});

it('says what each question is about, and offers money that went back without a name only where there is some', async () => {
  const row = { ...paid, others_unpaid: false, credit_held: true, return_owed: 600 }, held = (n: number, asks: string, more: object) => ({ ...row, instruction: uid(n), refunds: [refund('one', 600, 'refused', { asks })], ...more });
  list([held(5, 'back', { bank_returned: 300 }), held(7, 'back', { refunded_directly: 300, refund_after_return: true }), held(8, 'changed', {}), held(9, 'new', { returned_outside: 200, refunds: [refund('one', 600, 'held', { sent: 200 })] })]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  expect(screen.getAllByText(/^Money of this payment went back in another way\./)).toHaveLength(2);
  for (const text of ['The card processor refunded USD 3.00 that nobody asked for here.', 'The card processor refunded money that nobody asked for here, after some had been sent back by hand', /^Somebody had said that this is the same money as another one, and something about them has changed since\./]) expect(screen.getByText(text)).toBeTruthy();
  expect([5, 7, 8, 9].map((n) => [!!screen.queryByTestId('trail-refund-new-1-' + uid(n)), !!screen.queryByTestId('trail-refund-sent-1-' + uid(n)), !!screen.queryByTestId('trail-payment-record-1-' + uid(n)), !!screen.queryByText('I have sent this amount')])).toEqual([[true, true, true, false], [true, true, true, false], [true, false, true, false], [true, false, true, false]]);
});

it('of two credits with the same amount the later one stands, because the payer can take only that one', async () => {
  const same = (a: number, b: number, n: number) => !!screen.queryByTestId(`trail-refund-same-${a}-${b}-` + uid(n)), row = { ...paid, others_unpaid: false, credit_held: true, return_owed: 600 };
  list([{ ...row, refunds: [refund('one', 300, 'short'), refund('two', 300, 'held')] }, { ...row, instruction: uid(7), refunds: [refund('one', 300, 'refused'), refund('two', 300, 'held')] }]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  expect([same(1, 2, 5), same(2, 1, 5), same(1, 2, 7), same(2, 1, 7)]).toEqual([true, false, false, true]);
});

it('asks once more before a smaller amount counts for more than it is', async () => {
  const row = { ...paid, others_unpaid: false, refund_refused: true, return_owed: 500, refunds: [refund('five', 500, 'refused'), refund('three', 300, 'done')] }, press = 'trail-refund-same-1-2-' + uid(5), again = 'trail-payment-again';
  list([row]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5)); await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9');
  request.mockResolvedValueOnce(reply(409, { error: 'conflict', message: 'No such refund.' })); list([row]); await twice(press); await screen.findByText('Not confirmed: No such refund.'); expect(screen.queryByTestId(again)).toBeNull(); await screen.findByTestId(press);
  request.mockResolvedValueOnce(reply(409, { error: 'conflict', message: 'It is smaller.', reason: 'smaller' })); list([row]); await twice(press); await screen.findByText('Not confirmed: It is smaller.');
  expect(await screen.findByText('What is more than that does not go back then.')).toBeTruthy(); expect(screen.getByText('USD 3.00 is right for all of it')).toBeTruthy(); await screen.findByTestId(press);
  request.mockImplementationOnce(async (_url, o) => reply(200, { entry: JSON.parse(String(o!.body)).entry, owed: 0 })); list([]); await twice(again); await screen.findByText(/^Recorded: it is the same money/); expect(screen.queryByTestId(again)).toBeNull();
  const said = { case: 'CASE-9', entry: expect.any(String), credit: 'five', same_as: 'three' }; expect(posts().map(([, body]) => body)).toEqual([said, said, { ...said, smaller: true }]);
});

it('says so when what a case promised is not needed any more, and lets anybody take over what no case sends', async () => {
  const row = { ...paid, others_unpaid: false, case_closed_ref: 'CASE-1' }, promise = (n: number) => 'trail-payment-promise-' + uid(n);
  list([{ ...row, promise_void: 500 }, { ...row, instruction: uid(7), case_open: false, return_owed: 600, by_hand: 600 }, { ...row, instruction: uid(8), case_open: false, return_owed: 600, payer_can_take: 600 }, { ...row, instruction: uid(9), refund_unanswered: true }]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  for (const text of [/^Case CASE-1 said that it sends money by hand, and that is not needed any more, or not certain\./, /^Case CASE-1 said that it sends USD 5\.00 that is not needed any more, or not certain\. Do not send that\./]) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.queryByTestId(promise(8))).toBeNull(); expect(screen.getByText('I will send this amount back by hand')).toBeTruthy();
  for (const [n, says] of [[7, 'The case is closed as CASE-9. No money moved. Send USD 6.00 now, and record it here afterwards. Until then it stays on the list.'],
    [9, 'The case is closed as CASE-9. No money moved. Wait a few minutes and look at the card processor. Send USD 6.00 only if no refund went through there, and record it here afterwards. Until then it stays on the list.']] as const) {
    await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(n)), 'CASE-9'); await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(n)), '6');
    request.mockResolvedValueOnce(reply(200, { closed: true })); list([{ ...row, instruction: uid(9), refund_unanswered: true }]); await twice(promise(n)); expect(await screen.findByText(says)).toBeTruthy(); await screen.findByTestId('trail-payment-' + uid(9));
  }
  expect(posts()).toEqual([7, 9].map((n) => [`${ROOT}/${uid(n)}/close`, { case: 'CASE-9', seen: SEEN, by_hand_minor: 600 }]));
});

it('a credit can be the money that a case promised before: that is said with one tap, under that case, for all that it promised', async () => {
  const row = { ...paid, others_unpaid: false, credit_held: true, return_owed: 300, case_closed_ref: 'CASE-1', case_by_hand: 100, promise_void: 300, promise_other: 300, refunds: [refund('one', 300, 'held'), refund('two', 200, 'short')] }, press = 'trail-refund-promised-1-' + uid(5);
  // What was promised for another refund, which went through since, is not for a credit that comes later.
  // If a part of it was for that one and nobody said yet what became of it, this comes first: one tap would drop it.
  list([row, { ...row, instruction: uid(7), case_by_hand: 0, promise_void: 300, promise_other: 0, refunds: [refund('one', 200, 'held'), refund('two', 300, 'done')] }, { ...row, instruction: uid(8), case_by_hand: 0, promise_void: 500, promise_other: 200, refunds: [refund('one', 200, 'held'), refund('two', 300, 'done')] }]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  expect(screen.getAllByText(/^Case CASE-1 said that it sends money\. If this is that money, only say so\./)).toHaveLength(2); expect(screen.getAllByText(/^It also said that it sends USD 3\.00 for another refund, and that has to be settled first\./)).toHaveLength(1);
  expect([screen.queryByTestId('trail-refund-promised-2-' + uid(5)), screen.queryByTestId('trail-refund-promised-1-' + uid(7)), screen.queryByTestId('trail-refund-promised-1-' + uid(8))]).toEqual([null, null, null]); await twice(press); expect(posts()).toEqual([]);
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-1'); request.mockResolvedValueOnce(reply(200, { closed: true })); list([]);
  await fireEvent.press(screen.getByText('Refund 1 is what case CASE-1 said that it sends')); await screen.findByTestId('trail-payments-empty'); expect(posts()).toEqual([[`${ROOT}/${uid(5)}/close`, { case: 'CASE-1', seen: SEEN, by_hand_minor: 400 }]]);
  // That case may have sent it long ago. The answer must not have it sent once more.
  expect(screen.getByText('Recorded: refund 1 is what case CASE-1 sends. No money moved. This case sends USD 4.00 from now on, besides what is on record already. If that money has been sent already, do not send it again, and record it here. If it has not, send it, and record it here afterwards. Until then it stays on the list.')).toBeTruthy();
  expect(screen.queryByText(/Send USD 4\.00 now/)).toBeNull();
});

it('a case that says once more what it sends may have sent it already, and a refund without an answer is looked for first', async () => {
  const row = { ...paid, others_unpaid: false, case_open: false, case_closed_ref: 'CASE-1', return_owed: 600, by_hand: 600 }, press = (n: number) => 'trail-payment-promise-' + uid(n);
  for (const [more, says] of [[{ case_by_hand: 600 }, /do not send it again, and record it here\. If it has not, send it, and record it here afterwards/], [{ case_by_hand: 100, promise_void: 200, refund_ended: true }, /do not send it again, and record it here\. If it has not, wait a few minutes and look at the card processor\. Send it only if no refund went through there/],
    [{ case_open: true, promise_void: 600 }, /This case sends USD 5\.00 from now on, besides what is on record already\./], [{ case_by_hand: 300, return_owed: 300, by_hand: 300, returned_outside: 200 }, /This case sends USD 5\.00 from now on, besides what is on record already\./], [{ case_open: true, case_closed_ref: 'CASE-1' }, /^The case is closed as CASE-1\. No money moved\. Send USD 5\.00 now/]] as const) {
    list([{ ...row, ...more }]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
    await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-1'); await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(5)), '5');
    request.mockResolvedValueOnce(reply(200, { closed: true })); list([]); await twice(press(5)); expect(await screen.findByText(says)).toBeTruthy(); await cleanup();
  }
});

it('one transfer for several refunds is recorded for each, and only on a second tap as all for one, also when the money has left', async () => {
  const row = { ...paid, others_unpaid: false, refund_refused: true, return_owed: 500, by_hand: 500, refunds: [refund('five', 300, 'refused'), refund('two', 200, 'refused')] }, again = 'trail-payment-again';
  const refused = (reason: string) => reply(409, { error: 'conflict', message: `It is ${reason}.`, reason }), sent = () => posts().map(([, body]) => body), taken = () => request.mockImplementationOnce(async (_url, o) => reply(200, { entry: JSON.parse(String(o!.body)).entry, owed: 200 }));
  list([row]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5)); await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9'); await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(5)), '5');
  // For one of them. The answer to the first question is kept when the second one comes.
  request.mockResolvedValueOnce(refused('split')); list([row]); await twice('trail-payment-record-1-' + uid(5)); await screen.findByText('Not confirmed: It is split.');
  expect(screen.getByText('What still has to go back for anything else stays owed then, and has to be sent as well.')).toBeTruthy(); expect(screen.getByText('All of it was for this refund. Record it all the same')).toBeTruthy(); await screen.findByTestId('trail-payment-record-1-' + uid(5));
  request.mockResolvedValueOnce(refused('already_sent')); list([row]); await twice(again); await screen.findByText('Not confirmed: It is already_sent.'); await screen.findByTestId('trail-payment-record-1-' + uid(5));
  taken(); list([row]); await twice(again); await screen.findByText(/^Recorded: USD 5\.00 was sent back by hand/); expect(screen.queryByTestId(again)).toBeNull(); await screen.findByTestId('trail-payment-record-' + uid(5));
  // For none of them.
  request.mockResolvedValueOnce(refused('split')); list([row]); await twice('trail-payment-record-' + uid(5)); await screen.findByText('Not confirmed: It is split.'); expect(screen.getByText('None of it was for a refund. Record it all the same')).toBeTruthy(); await screen.findByTestId('trail-payment-record-' + uid(5));
  taken(); list([]); await twice(again); await screen.findByTestId('trail-payments-empty');
  const one = { case: 'CASE-9', entry: expect.any(String), amount_minor: 500, credit: 'five' }, none = { ...one, credit: null };
  expect(sent()).toEqual([one, { ...one, whole: true }, { ...one, whole: true, already_sent: true }, none, { ...none, whole: true }]);
});

it('a refund that ended without an answer may have gone through, and whoever sends the money hears that, also the next one', async () => {
  const row = { ...paid, others_unpaid: false, refund_ended: true, return_owed: 300, by_hand: 300, refunds: [refund('one', 500, 'ended', { owes: 300, sent: 200 })] }, says = 'A refund had no answer and is not sent any more, because somebody recorded money for it, or the card processor returned some by itself. Not all of it has gone back';
  list([row, { ...row, instruction: uid(7), case_open: false, case_closed_ref: 'CASE-1' }]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  expect(screen.getAllByText(says)).toHaveLength(1); expect(screen.getAllByText(/^A refund that had no answer is not sent any more\. It may have gone through all the same\. Wait a few minutes/)).toHaveLength(2);
  expect(screen.getAllByText('Refund 1: USD 5.00 had no answer, and is not sent any more. It may have gone through all the same')).toHaveLength(2);
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(7)), 'CASE-9'); await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(7)), '3'); request.mockResolvedValueOnce(reply(200, { closed: true })); list([]); await twice('trail-payment-promise-' + uid(7));
  expect(await screen.findByText(/^The case is closed as CASE-9\. No money moved\. Wait a few minutes and look at the card processor\. Send USD 3\.00 only if no refund went through there/)).toBeTruthy();
});

it('says that a carrier changed an amount, that a refund taken back is only a guess, and calls no case closed that never was', async () => {
  const row = { ...paid, others_unpaid: false };
  list([{ ...row, credit_changed: true, refunds: [refund('one', 500, 'done')] }, { ...row, instruction: uid(7), refund_refused: true, return_owed: 500, by_hand: 500, refunds: [refund('one', 500, 'undone', { guess: true }), refund('two', 300, 'done')] }, { ...row, instruction: uid(8), case_open: false, return_owed: 300, payer_can_take: 300, refunds: [refund('one', 300, 'offered')] }]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  for (const text of [/^The carrier states another amount now for a refund that was asked for already\./, /^The card processor did not say which refund it took back/, 'Money still has to go back to the payer']) expect(screen.getAllByText(text)).toHaveLength(1);
  expect(screen.queryByText('The case is closed, and money still has to go back to the payer')).toBeNull();
});

it('the same money can be recorded again after its entry was corrected, also when the first answer was lost', async () => {
  const owed = { ...paid, others_unpaid: false, return_owed: 600, by_hand: 600 }, press = 'trail-payment-record-' + uid(5), sent = () => (posts() as [string, { entry: string }][]).filter(([url]) => /\/returns$/.test(url)).map(([, body]) => body.entry);
  list([owed]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9'); await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(5)), '6');
  const lost = async () => { request.mockResolvedValueOnce(reply(200, {})); list([owed]); await twice(press); await screen.findByText(/^Not confirmed: The answer could not be read/); await screen.findByTestId(press); };
  // Somebody else corrected it. The server says so once.
  await lost(); request.mockResolvedValueOnce(reply(409, { error: 'conflict', message: 'It was corrected.', reason: 'other_entry' })); list([owed]); await twice(press); await screen.findByText('Not confirmed: It was corrected.'); await screen.findByTestId(press);
  await lost(); expect([sent()[0] === sent()[1], sent()[1] === sent()[2]]).toEqual([true, false]);
  // It is corrected here.
  request.mockResolvedValueOnce(reply(200, { returns: [{ entry: sent()[2], instruction: uid(5), trip: uid(2), payer: uid(4), provider: 'Test transit', amount: 600, currency: 'USD', answer: 'sent', credit: null, same_as: null, covers: 0, case: 'CASE-9', recorded_at: '2026-12-22T10:00:00Z', corrected_at: null, corrected_case: null }], next: null }));
  await fireEvent.press(screen.getByTestId('trail-returns-show')); await fireEvent.changeText(await screen.findByTestId('trail-return-case-' + sent()[2]), 'CASE-11');
  request.mockResolvedValueOnce(reply(200, { corrected: true, owed: 600, leaving: false })); list([owed]); await twice('trail-return-correct-' + sent()[2]); await screen.findByText(/^The entry is corrected/); await screen.findByTestId(press);
  request.mockImplementationOnce(async (_url, o) => reply(200, { entry: JSON.parse(String(o!.body)).entry, owed: 0 })); list([]); await twice(press); await screen.findByText(/^Recorded: USD 6\.00 was sent back by hand/);
  expect(new Set(sent()).size).toBe(3);
});

it('money that has left all the same can be recorded after a refusal that asks for it, and after no other one', async () => {
  const row = { ...paid, others_unpaid: false, refund_accepted: true, return_owed: 600, with_processor: 600 }, again = 'trail-payment-again', press = 'trail-payment-record-' + uid(5);
  list([row]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  expect(screen.getByText('The card processor accepted USD 6.00 and has not said how it ended. Do not send that by hand.')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9'); await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(5)), '6');
  request.mockResolvedValueOnce(reply(409, { error: 'conflict', message: 'This case already has another amount.' })); list([row]); await twice(press);
  await screen.findByText('Not confirmed: This case already has another amount.'); expect(screen.queryByTestId(again)).toBeNull(); await screen.findByTestId(press);
  request.mockResolvedValueOnce(reply(409, { error: 'conflict', message: 'It can still go back by itself.', reason: 'already_sent' })); list([row]); await twice(press);
  await screen.findByText('Not confirmed: It can still go back by itself.'); expect(await screen.findByText('If the money has not left yet, do not send it.')).toBeTruthy(); await screen.findByTestId(press);
  request.mockImplementationOnce(async (_url, o) => reply(200, { entry: JSON.parse(String(o!.body)).entry, owed: 0 })); list([row]); await twice(again);
  await screen.findByText(/^Recorded: USD 6\.00 was sent back by hand/); expect(screen.queryByTestId(again)).toBeNull();
  const sent = posts().map(([, body]) => body); expect(sent).toHaveLength(3); expect(sent[2]).toEqual({ ...sent[1], already_sent: true });
});

it('says what to wait for while the bank decides, and why a closed case is still here', async () => {
  const row = { ...paid, others_unpaid: false };
  list([{ ...row, refund_refused: true, dispute_open: true }, { ...row, instruction: uid(7), case_open: false, refund_refused: true, return_owed: 600, payer_can_take: 600, case_closed_ref: 'CASE-1' }, { ...row, instruction: uid(8), bank_after_return: true, bank_returned: 300 }, { ...row, instruction: uid(9), return_corrected: true, refund_undone: true }]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  for (const text of ["The payer's bank has not decided a dispute, and may take the money back itself", /^Do not send any money before the bank has decided\./, 'The case is closed, and money still has to go back to the payer', 'The payer can take USD 6.00 as a refund. Do not send that by hand.',
    "The payer's bank took money back after some had been sent back by hand", "The payer's bank took USD 3.00 back.", /^An entry about money that was sent back by hand was wrong/, 'The card processor had reported a refund and took that back']) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getAllByText('The card processor refused a refund, or took one back that had gone through')).toHaveLength(2);
  expect([5, 7, 8, 9].map((n) => !!screen.queryByTestId('trail-payment-act-' + uid(n)))).toEqual([false, false, true, true]);
});

it('says what the payer can take and never asked for, and nothing else about it', async () => {
  const text = 'The payer can take a refund of USD 2.00 and has not asked for it yet. Do not send that by hand. Their account cannot be deleted before it went back.';
  list([{ ...paid, others_unpaid: false, refund_refused: true, return_owed: 1000, by_hand: 1000, unclaimed: 200 }, { ...paid, instruction: uid(7) }]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5)); expect(screen.getAllByText(text)).toHaveLength(1); expect(screen.getByText('USD 10.00 of it has to be sent back by hand.')).toBeTruthy();
});

const quiet = { ...paid, others_unpaid: false, case_open: false }, take = (refundNo: number, n = 5) => `trail-refund-take-${refundNo}-${uid(n)}`, local = dayTime;
const SOON = new Date(Date.now() + 86_400_000).toISOString(), LATE = '2026-12-20T10:00:00Z', FIRST = /^To send it by hand instead, take it over first\. From then on neither the payer nor the app sends it, so you have to\./;
const waiting = { ...quiet, unclaimed: 200, by_itself: [alone('credit-a', 200, 'waits', { from: SOON })] };
const taken = { ...quiet, case_open: true, credit_held: true, return_owed: 200, refunds: [refund('credit-a', 200, 'held')], by_itself: [alone('credit-a', 200, 'taken', { case: 'CASE-9', since: LATE })] };
/** The server's answer to a take-over. */
const over = (sends: number | null, more: object = {}) => reply(200, { taken: true, sends, stated: true, since: null, ...more });

it('says of every credit that waits how much it is, that the payer can take it, and when it goes back by itself if they do not', async () => {
  list([waiting, { ...quiet, instruction: uid(7), return_owed: 600, payer_can_take: 600, unclaimed: 200, refunds: [refund('credit-b', 600, 'offered'), refund('credit-c', 100, 'done')], by_itself: [alone('credit-b', 600, 'waits'), alone('credit-d', 300, 'waits', { from: LATE })] }]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  // One that nobody asked for is not among the refunds. It is counted on from there, and what the line about it says besides is not said twice.
  for (const text of ['Nobody has to settle this payment now.', 'Refund 1: USD 2.00 was credited by the carrier, and the payer can take it', 'credit-a', `If the payer does not take it, it goes back by itself after ${local(SOON)}.`,
    'What the payer has not asked for yet stands below. Their account cannot be deleted before it went back.',
    'Refund 1: USD 6.00 was credited by the carrier, and the payer can take it', 'Another credit of this payment went back already, and the carrier may have corrected that one. So this one does not go back by itself. The payer can take it, and if they do not, you are asked about it after a week.',
    'Refund 3: USD 3.00 was credited by the carrier, and the payer can take it', `It was to go back by itself after ${local(LATE)}, and has not yet. The app tries it again.`,
    'What the payer has not asked for yet stands below. No more than USD 2.00 of it can still go back. Their account cannot be deleted before it went back.']) expect(screen.getAllByText(text)).toHaveLength(1);
  expect(screen.queryByText(/has not asked for it yet\. Do not send that by hand/)).toBeNull(); expect(screen.queryByText(/^Nobody pressed for this refund/)).toBeNull();
  // What it means to take one over is there before the button is pressed.
  expect(screen.getAllByText(FIRST)).toHaveLength(3); expect(screen.getAllByText('Take over refund 1. I will send it by hand')).toHaveLength(2);
  expect([take(1), take(1, 7), take(2, 7), take(3, 7)].map((name) => !!screen.queryByTestId(name))).toEqual([true, true, false, true]);
});

it('says why a credit does not go back by itself after another one of the payment went back', async () => {
  const WHY = 'Another credit of this payment went back already, and the carrier may have corrected that one. So this one does not go back by itself. The payer can take it, and if they do not, you are asked about it after a week.';
  const second = { ...waiting, refunds: [refund('credit-b', 300, 'done')], by_itself: [alone('credit-a', 200, 'waits')] };
  list([second, { ...second, instruction: uid(7), case_open: true }, { ...second, instruction: uid(8), by_itself: [alone('credit-a', 200, 'waits', { from: SOON })] }, { ...second, instruction: uid(9), refunds: [refund('credit-b', 300, 'by_hand')] }]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(9));
  // Where another one is not back yet, or something is open, that is the reason.
  for (const [text, times] of [[WHY, 1], ['It does not go back by itself yet, because something else about this payment has to be settled first.', 2], [`If the payer does not take it, it goes back by itself after ${local(SOON)}.`, 1]] as const) expect(screen.getAllByText(text)).toHaveLength(times);
  expect(screen.getAllByText(FIRST)).toHaveLength(4);
});

it('says after a take-over what to ask before any money is sent: whose case it was, and whether the carrier still states it', async () => {
  const TOOK = 'Case CASE-9 took it over: neither the payer nor the app sends this USD 2.00 any more. ', THEN = 'Send USD 2.00 by hand only after that, and record it here afterwards. Until then it stays on the list.';
  const HAD = `Case CASE-9 has had it since ${local(LATE)}. If that was not you, ask first whether the money was sent already. `, OTHER = 'The carrier states another credit now, and that may be the same money. Ask the carrier how much this payer gets in all before you send anything. ', UNREAD = 'The carrier could not be read just now, so this amount is from an earlier day. Ask the carrier whether it still stands before you send anything. ';
  for (const [answer, says] of [[over(200, { since: LATE }), TOOK + HAD + THEN], [over(200, { stated: false }), TOOK + OTHER + THEN], [over(200, { stated: null }), TOOK + UNREAD + THEN], [over(200, { stated: null, since: LATE }), TOOK + HAD + UNREAD + THEN],
    [over(300), `${TOOK}Send USD 3.00 by hand now, and record it here afterwards. Until then it stays on the list. The carrier credits more now than before, so this is more than you saw here.`]] as const) {
    list([waiting]); const view = await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5)); await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9');
    request.mockResolvedValueOnce(answer); list([taken]); await twice(take(1)); expect(await screen.findByText(says)).toBeTruthy(); await view.unmount();
  }
});

it('while the bank decides, or a refund is on its way, it says so and offers nobody to take a credit over', async () => {
  const both = { ...waiting, return_owed: 600, payer_can_take: 600, refunds: [refund('credit-b', 600, 'offered')], by_itself: [alone('credit-a', 200, 'waits'), alone('credit-b', 600, 'waits')] };
  list([{ ...both, dispute_open: true }, { ...waiting, instruction: uid(7), refund_waiting: true, by_itself: [alone('credit-a', 200, 'waits')] },
    ...['asked', 'accepted', 'accepted_after_close'].map((state, i) => ({ ...waiting, instruction: uid(8 + i), refunds: [refund('credit-c', 100, state)], by_itself: [alone('credit-a', 200, 'waits')] }))]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(10));
  expect(screen.getAllByText("The payer's bank decides first. Until then the payer cannot take it, and it does not go back by itself.")).toHaveLength(2);
  for (const text of ['Refund 1: USD 6.00 was credited by the carrier', 'Refund 2: USD 2.00 was credited by the carrier']) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.queryByText(/The payer can take USD 6\.00/)).toBeNull();
  expect(screen.getAllByText('It does not go back by itself yet, because another refund of this payment has no outcome yet. Do not send it by hand before that.')).toHaveLength(4);
  expect(screen.queryByText(FIRST)).toBeNull(); expect(screen.queryByText(/^Take over refund/)).toBeNull();
});

it('takes a credit over once, under a case, and then says whose case it is and how it is settled', async () => {
  list([waiting]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  expect(screen.getByTestId(take(1)).props.accessibilityState).toEqual({ disabled: true });
  for (const bad of ['', 'x', 'two words']) { await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), bad); await twice(take(1)); }
  expect(posts()).toEqual([]);
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), ' CASE-9 '); expect(screen.getByTestId(take(1)).props.accessibilityState).toEqual({ disabled: false });
  request.mockResolvedValueOnce(over(200)); list([taken]); await twice(take(1));
  expect(await screen.findByText('Case CASE-9 took it over: neither the payer nor the app sends this USD 2.00 any more. Send USD 2.00 by hand now, and record it here afterwards. Until then it stays on the list.')).toBeTruthy();
  expect(posts()).toEqual([[`${ROOT}/${uid(5)}/take-over`, { case: 'CASE-9', credit: 'credit-a' }]]);
  // Read again. It is a question now, but nobody had settled anything before, and whoever took it over sends it.
  for (const text of ['Somebody took a credit over, to send it back by hand. Until that is on record, the payer is not offered it, and it does not go back by itself', 'Refund 1: USD 2.00 was credited by the carrier and waits for your answer',
    `Case CASE-9 took this over on ${local(LATE)}, so neither the payer nor the app sends it. If that was not you, ask before you send anything. After it was sent by hand, record it below.`,
    'If it was not sent and nobody will send it, say under the same case that it is money of its own. Then the payer can take it again.']) expect(await screen.findByText(text)).toBeTruthy();
  for (const text of [/after somebody had settled something here/, /^A refund or credit waits for your answer below/, FIRST]) expect(screen.queryByText(text)).toBeNull();
  // The answers are the same as for any other one that waits for them.
  request.mockImplementationOnce(async (_url, o) => reply(200, { entry: JSON.parse(String(o!.body)).entry, owed: 200 })); list([taken]); await twice('trail-refund-new-1-' + uid(5)); await screen.findByText(/^Recorded: it is money of its own/);
  await fireEvent.changeText(await screen.findByTestId('trail-payment-amount-' + uid(5)), '2');
  request.mockImplementationOnce(async (_url, o) => reply(200, { entry: JSON.parse(String(o!.body)).entry, owed: 0 })); list([]); await twice('trail-payment-record-1-' + uid(5)); await screen.findByText(/^Recorded: USD 2\.00 was sent back by hand/);
  const by = { case: 'CASE-9', entry: expect.any(String), credit: 'credit-a' }; expect(posts().slice(1)).toEqual([0, 200].map((amount_minor) => [`${ROOT}/${uid(5)}/returns`, { ...by, amount_minor }]));
});

it('says after a take-over how much to send, or that something has to be said about it before anybody sends anything', async () => {
  const pair = [refund('credit-x', 200, 'replaced', { same_as: 'credit-a' }), refund('credit-a', 200, 'offered')], AGAIN = /^Somebody had said that this is the same money as another one, and something about them has changed since\./;
  list([{ ...waiting, refunds: pair }]); const view = await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5)); expect(screen.queryByText(AGAIN)).toBeNull();
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9'); request.mockResolvedValueOnce(over(null));
  list([{ ...taken, refunds: ['credit-x', 'credit-a'].map((credit) => refund(credit, 200, 'held', { asks: 'changed' })) }]); await twice(take(2));
  expect(await screen.findByText('Case CASE-9 took it over: neither the payer nor the app sends this USD 2.00 any more. Do not send it yet: first say below what it is. If it is money of its own, take it over once more after that, and then send it. It stays on the list until it is settled.')).toBeTruthy();
  expect(await screen.findAllByText(AGAIN)).toHaveLength(2); expect(screen.getAllByText(/^Case CASE-9 took this over on /)).toHaveLength(1); expect(screen.getByTestId('trail-refund-same-1-2-' + uid(5))).toBeTruthy(); await view.unmount();
  // One that is a question already stays the question that it is, so nothing is asked once more. Here not all of it can go back any more.
  list([{ ...taken, refunds: [pair[0], refund('credit-a', 200, 'held')], by_itself: [alone('credit-a', 200, 'stuck')] }]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9'); request.mockResolvedValueOnce(over(150)); list([taken]); await twice(take(2)); await screen.findByText('Case CASE-9 took it over: neither the payer nor the app sends this USD 2.00 any more. Send USD 1.50 by hand now, and not more than that, and record it here afterwards. Until then it stays on the list.');
});

it('a take-over that was refused or has no clear answer is not called done, and the payment is read again', async () => {
  const other = 'Case CASE-3 has taken this credit over already. Nothing was changed. Do not send any money before you have asked there.';
  for (const [answer, says] of [[async () => reply(409, { error: 'conflict', message: other }), `Not confirmed: ${other}`], [async () => reply(200, {}), 'Not confirmed: The answer could not be read. Refresh the list.'],
    [async () => over(200, { taken: false }), 'Not confirmed: The answer could not be read. Refresh the list.'], [async () => over(200, { sends: undefined }), 'Not confirmed: The answer could not be read. Refresh the list.'],
    // An answer that does not say what has to be asked first is no answer.
    [async () => over(200, { stated: undefined }), 'Not confirmed: The answer could not be read. Refresh the list.'], [async () => over(200, { since: undefined }), 'Not confirmed: The answer could not be read. Refresh the list.'], [async () => reply(502, { message: 'The server is being restarted.' }), 'Not confirmed: The server is being restarted.'],
    [async () => { throw new Error('offline'); }, 'Not confirmed: Request could not be confirmed.']] as const) {
    list([waiting]); const view = await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5)); await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9');
    request.mockImplementationOnce(answer); list([waiting]); const before = request.mock.calls.length; await twice(take(1));
    expect((await screen.findByText(says)).props.accessibilityRole).toBe('alert'); expect(screen.queryByText(/took it over/)).toBeNull();
    // It can be pressed again: the same case can say it twice.
    await screen.findByTestId(take(1)); expect(request.mock.calls.length - before).toBe(2); expect(screen.queryByTestId('trail-payment-again')).toBeNull(); await view.unmount();
  }
});

it('says whose case a credit is as long as money has to go back for it, and what else a credit waits for', async () => {
  const row = (n: number, one: object, by: object, more: object = {}) => ({ ...taken, instruction: uid(n), refunds: [one], by_itself: [by], ...more }), mine = alone('one', 600, 'taken', { case: 'CASE-3' }), stuck = alone('one', 600, 'stuck'), THEIRS = /^Case CASE-3 took this over, so neither the payer nor the app sends it\./;
  const on = async (payment: object, texts: [RegExp, number][]) => { list([payment]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId(/^trail-payment-af/); expect(texts.map(([text]) => [text, screen.queryAllByText(text).length])).toEqual(texts); await cleanup(); };
  const NEW = /after somebody had settled something here/, BACK = /^Money of this payment went back in another way\./, WEEK = /^This was to go back by itself, and was still here a week later\. The carrier or the card processor could not be read, or it cannot go back by itself any more\./, ANSWER = /^A refund or credit waits for your answer below\./, OVER = /^Somebody took a credit over/, NOT = /^If it was not sent and nobody will send it/;
  // Money went back in another way since: that is asked, and the case may have sent the money already.
  await on(row(5, refund('one', 600, 'held', { asks: 'back' }), mine, { refunded_directly: 300 }), [[BACK, 1], [THEIRS, 1], [NOT, 1], [NEW, 0], [ANSWER, 1], [OVER, 0]]);
  // A part was sent. Whoever sends the rest has to know whose case it is.
  await on(row(5, refund('one', 600, 'short', { sent: 200, owes: 400 }), mine, { credit_held: false, credit_short: true }), [[THEIRS, 1], [NOT, 0], [NEW, 0]]);
  await on(row(5, refund('one', 600, 'by_hand', { sent: 600 }), mine, { credit_held: false }), [[THEIRS, 0], [NOT, 0]]);
  await on(row(5, refund('one', 600, 'held'), stuck), [[WEEK, 1], [/^If it still stands, send it by hand and record it below\. Or say that it is money of its own\./, 1], [NEW, 0], [ANSWER, 1], [OVER, 0], [THEIRS, 0]]);
  await on(row(5, refund('one', 600, 'held', { asks: 'changed' }), stuck), [[WEEK, 0], [/^Somebody had said that this is the same money as another one/, 1]]);
  await on(row(5, refund('one', 600, 'by_hand'), stuck, { credit_held: false }), [[WEEK, 0], [/^Take it over before/, 0]]);
  // Another one waits for another answer.
  await on({ ...taken, refunds: [refund('one', 600, 'held'), refund('two', 100, 'held')], by_itself: [mine] }, [[THEIRS, 1], [NEW, 1], [ANSWER, 1], [OVER, 1]]);
});

it('a credit that got stuck is taken over before it is sent as well, so that two people here do not both send it', async () => {
  const stuck = { ...taken, by_itself: [alone('credit-a', 200, 'stuck')] }, HOW = 'Take it over before you send it, so that nobody else here sends it too. Then send it, then record it here.', button = /^Take over refund/;
  list([stuck]); const view = await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  expect(screen.getByText(HOW)).toBeTruthy(); expect(screen.queryByText(FIRST)).toBeNull();
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9'); request.mockResolvedValueOnce(over(200)); list([taken]); await twice(take(1));
  expect(await screen.findByText(/^Case CASE-9 took this over on .*, so neither the payer nor the app sends it\./)).toBeTruthy(); expect(screen.queryByText(HOW)).toBeNull(); expect(screen.queryByText(button)).toBeNull();
  expect(posts()).toEqual([[`${ROOT}/${uid(5)}/take-over`, { case: 'CASE-9', credit: 'credit-a' }]]); await view.unmount();
  // Nobody could record it now, so nobody is told to send it.
  for (const [more, says] of [[{ dispute_open: true }, "The payer's bank decides first. Do not send this one by hand before that."], [{ refund_waiting: true }, 'Another refund of this payment has no outcome yet. Do not send this one by hand before that.']] as const) {
    list([{ ...stuck, ...more }]); const now = await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
    expect(screen.getByText(says)).toBeTruthy(); expect(screen.queryByText(HOW)).toBeNull(); expect(screen.queryByText(button)).toBeNull(); await now.unmount();
  }
  // Somebody has to say something else about it first.
  list([{ ...stuck, refunds: [refund('credit-a', 200, 'held', { asks: 'back' })] }]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5)); expect(screen.queryByText(button)).toBeNull();
});

it('does not say that a person has no payment where the server cannot look for a payer', async () => {
  for (const answer of [{ payments: [] }, { payments: [], payers: false }]) {
    list([]); const view = await render(<AdminTrailPaymentsScreen />); await screen.findByText('No Trail payment waits for anybody.');
    await fireEvent.changeText(screen.getByTestId('trail-payments-word'), uid(4)); request.mockResolvedValueOnce(reply(200, answer)); await fireEvent.press(screen.getByTestId('trail-payments-find'));
    expect(await screen.findByText(/^No payment was found by its number or a case\..*This server cannot look for a payer's id yet, so a person can have payments all the same\.$/)).toBeTruthy(); await view.unmount();
  }
});

it('says that nobody pressed for a refund that was asked for by itself', async () => {
  list([{ ...quiet, refunds: [refund('one', 100, 'accepted'), refund('two', 200, 'done'), refund('three', 300, 'done')], by_itself: [alone('one', 100, 'asked'), alone('two', 200, 'asked')] }]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  expect(screen.getAllByText('Nobody pressed for this refund. The app asked for it by itself.')).toHaveLength(2); expect(screen.queryByText(/^Take over refund/)).toBeNull();
});

it('works with a server that sends no credit back by itself, and shows nothing that it cannot read', async () => {
  const old = { ...quiet, return_owed: 600, payer_can_take: 600, unclaimed: 200, refunds: [refund('one', 600, 'offered')] };
  for (const payment of [old, { ...old, by_itself: [] }]) {
    list([payment]); const view = await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
    for (const text of ['Refund 1: USD 6.00 was credited by the carrier, and the payer can take it', 'The payer can take USD 6.00 as a refund. Do not send that by hand.', /^The payer can take a refund of USD 2\.00 and has not asked for it yet\. Do not send that by hand\./]) expect(screen.getByText(text)).toBeTruthy();
    for (const text of [/goes? back by itself/, FIRST, /^Take over refund/]) expect(screen.queryByText(text)).toBeNull(); await view.unmount();
  }
  for (const by_itself of [null, [alone('one', 600, 'lost')], [alone('one', -1, 'waits')]]) {
    list([{ ...old, by_itself }]); const view = await render(<AdminTrailPaymentsScreen />); await screen.findByText('The list could not be verified.'); expect(screen.queryByTestId('trail-payment-' + uid(5))).toBeNull(); await view.unmount();
  }
});

it('offers no take-over where the two answers of the server do not fit, because something changed between them', async () => {
  list([{ ...waiting, refunds: [refund('credit-b', 600, 'held')], by_itself: [alone('credit-b', 600, 'waits', { from: SOON }), alone('credit-a', 200, 'taken', { case: 'CASE-3' })] }, { ...waiting, instruction: uid(7), by_itself: [alone('credit-a', 200, 'asked')] }]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(7));
  expect(screen.queryByText(/^Take over refund/)).toBeNull(); expect(screen.queryByText(/goes back by itself/)).toBeNull(); expect(screen.queryByTestId('trail-refund-2-' + uid(5))).toBeNull(); expect(screen.queryByTestId('trail-refund-1-' + uid(7))).toBeNull();
  expect(screen.getAllByText(/^The payer can take a refund of USD 2\.00 and has not asked for it yet\. Do not send that by hand\./)).toHaveLength(2);
});

it('money that was sent for something else is not taken for a credit that waits', async () => {
  list([waiting]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5)); expect(screen.queryByText('I have sent this amount')).toBeNull();
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9'); await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(5)), '2');
  request.mockImplementationOnce(async (_url, o) => reply(200, { entry: JSON.parse(String(o!.body)).entry, owed: 0 })); list([waiting]); await fireEvent.press(screen.getByText('I have sent this amount, for something else')); await screen.findByText(/^Recorded: USD 2\.00 was sent back by hand/);
  expect(posts()).toEqual([[`${ROOT}/${uid(5)}/returns`, { case: 'CASE-9', entry: expect.any(String), amount_minor: 200, credit: null }]]);
});

it('finds the payments of a payer, and says that this is possible', async () => {
  list([]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payments-empty');
  await fireEvent.changeText(screen.getByLabelText("Payment number, payer's id or case reference"), uid(4)); request.mockResolvedValueOnce(reply(200, { payments: [waiting, { ...quiet, instruction: uid(7) }] })); await fireEvent.press(screen.getByTestId('trail-payments-find'));
  await screen.findByTestId('trail-payment-' + uid(5)); expect(screen.getByTestId('trail-payment-' + uid(7))).toBeTruthy(); expect(request.mock.calls[1][0]).toBe(`${ROOT}/find?word=${uid(4)}`);
  // After a take-over the same payments are read again.
  await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9'); request.mockResolvedValueOnce(over(200)); request.mockResolvedValueOnce(reply(200, { payments: [taken] })); await twice(take(1));
  expect(await screen.findByText(/^Case CASE-9 took this over/)).toBeTruthy(); expect(request.mock.calls[3][0]).toBe(`${ROOT}/find?word=${uid(4)}`);
});

it('a take-over that is under way cannot be pressed again, and whoever signs in next neither sends nor hears anything', async () => {
  let answer!: (value: Response) => void; const next = () => { seedObservedOwnerSession('operator-B', 'initial'); setDiscoveryViewerFromSession('operator-B'); };
  list([waiting]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5)); await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9');
  request.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; })); await twice(take(1));
  expect(screen.getByTestId(take(1)).props.accessibilityState).toEqual({ disabled: true }); await twice(take(1)); expect(posts()).toHaveLength(1);
  await act(async () => { next(); }); await act(async () => { answer(over(200)); });
  expect(request).toHaveBeenCalledTimes(2); expect(screen.queryByText(/took it over|Not confirmed/)).toBeNull(); expect(screen.queryByTestId('trail-payment-' + uid(5))).toBeNull(); await cleanup();
  // Pressed at the moment at which somebody else signs in.
  seedObservedOwnerSession('operator-A', 'initial'); setDiscoveryViewerFromSession('operator-A'); list([waiting]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5)); await fireEvent.changeText(screen.getByTestId('trail-payment-case-' + uid(5)), 'CASE-9');
  await act(async () => { next(); void fireEvent.press(screen.getByTestId(take(1))); }); expect(posts()).toHaveLength(1);
});

it('warns while a refund may be on its way, and does not offer to close the case then', async () => {
  const row = { ...paid, others_unpaid: false };
  list([{ ...row, refund_unanswered: true, refund_waiting: true }, { ...row, instruction: uid(7), refund_accepted: true }, { ...row, instruction: uid(8), refund_after_close: true, case_closed_ref: 'CASE-1' }, { ...row, instruction: uid(9), credit_short: true, return_owed: 400 }]);
  await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  for (const text of [/may be on its way\. Do not send the money yourself\. The case can be closed later/, 'The card processor accepted a refund more than an hour ago and has not said how it ended', /^The card processor took a refund up after the case was closed/, /^The payer cannot take a credit, because money/]) expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getAllByText(/^Do not send this money yourself: the refund is at the card processor/)).toHaveLength(2);
  expect(screen.queryByTestId('trail-payment-act-' + uid(5))).toBeNull(); expect(screen.getByTestId('trail-payment-act-' + uid(7))).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(9)), '4.01'); expect(screen.getByText('This is more than what still has to go back.')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('trail-payment-amount-' + uid(9)), '4'); expect(screen.queryByText('This is more than what still has to go back.')).toBeNull();
});

it('shows every entry, corrects a wrong one, and says so when the payer cannot be reached any more', async () => {
  const entry = { entry: uid(31), instruction: uid(5), trip: uid(2), payer: uid(4), provider: 'Test transit', amount: 600, currency: 'USD', answer: 'sent', credit: null, same_as: null, covers: 0, case: 'CASE-9', recorded_at: '2026-12-22T10:00:00Z', corrected_at: null, corrected_case: null };
  const old = { ...entry, amount: 0, answer: 'same', covers: 0, credit: 'credit-b', same_as: 'credit-a', entry: uid(32), corrected_at: '2026-12-22T11:00:00Z', corrected_case: 'CASE-10' };
  list([{ ...paid, others_unpaid: false, returned_twice: true, returned_outside: 600 }]); await render(<AdminTrailPaymentsScreen />); await screen.findByTestId('trail-payment-' + uid(5));
  expect(screen.getByText(/^More went back than should have\./)).toBeTruthy(); expect(screen.getByTestId('trail-payment-act-' + uid(5))).toBeTruthy();
  request.mockResolvedValueOnce(reply(200, { returns: [entry], next: uid(31) })); await fireEvent.press(screen.getByTestId('trail-returns-show')); await screen.findByTestId('trail-return-' + uid(31));
  request.mockResolvedValueOnce(reply(200, { returns: [old], next: null })); await fireEvent.press(screen.getByTestId('trail-returns-more')); await screen.findByTestId('trail-return-' + uid(32));
  for (const text of [/case CASE-10\. It counts no longer\.$/, 'Test transit · USD 6.00 sent back by hand', 'Test transit · A refund is the same money as another one', 'For credit-b', 'Same as credit-a']) expect(screen.getByText(text)).toBeTruthy(); expect(screen.queryByTestId('trail-return-correct-' + uid(32))).toBeNull();
  await twice('trail-return-correct-' + uid(31)); expect(posts()).toEqual([]);
  await fireEvent.changeText(screen.getByTestId('trail-return-case-' + uid(31)), 'CASE-11');
  request.mockResolvedValueOnce(reply(200, { corrected: true, owed: 600, leaving: true })); list([paid]); await twice('trail-return-correct-' + uid(31));
  expect(await screen.findByText(/^The entry is corrected and counts no longer\. USD 6\.00 still has to go back to the payer\. The payer's account is being deleted or is gone already/)).toBeTruthy();
  expect(posts()).toEqual([[`${ROOT}/returns/${uid(31)}/correct`, { case: 'CASE-11' }]]);
  expect(request.mock.calls.map(([url]) => url).filter((url) => /returns(\?|$)/.test(url))).toEqual([`${ROOT}/returns`, `${ROOT}/returns?before=${uid(31)}`]);
});

it('shows nothing to anybody but an administrator', async () => {
  mockContext = { ...operator, role: 'user' }; await render(<AdminTrailPaymentsScreen />); await act(async () => {});
  expect(screen.queryByRole('header', { name: 'Trail payments' })).toBeNull(); expect(request).not.toHaveBeenCalled();
});
