/** Support sees every payment of a booking and says which one is refunded. Nothing is chosen beforehand, and nothing is sent without a confirmation. */
import React from 'react';
import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

const mockFetch = jest.fn();
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => 'synthetic-token' }));

import { BookingRefundPanel, toMinor } from '../BookingRefundPanel.tsx';
import { dayTime } from '../../../lib/dateTime/dayTime.ts';

const payment = (n: number, over: object = {}) => ({
  paymentId: `00000000-0000-4000-8000-00000000000${n}`, state: 'succeeded', paidAt: `2026-08-1${n}T12:00:00.000Z`, startedAt: '2026-08-10T12:00:00.000Z', method: { kind: 'card', brand: 'visa' },
  currency: 'USD', amountMinor: 4400, refundedMinor: 0, refundNotReportedMinor: 0, paidOutsideMinor: 0, refundUnderWay: false, underWayMinor: 0, failedRefunds: [], remainingMinor: 4400, inPayout: false, ...over,
});
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
let ownBooking = false;
let payments: object[], refund: () => unknown, alert: jest.SpyInstance;
const refunds = () => mockFetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => ({ url, body: JSON.parse(init.body), key: init.headers['Idempotency-Key'] }));
const confirm = async () => { const buttons = alert.mock.calls.at(-1)![2]; await act(async () => { buttons.find((b: { text: string }) => b.text === 'Refund').onPress(); }); };

beforeEach(async () => {
  ownBooking = false;
  await AsyncStorage.clear();
  payments = [payment(1), payment(2, { refundedMinor: 1100, remainingMinor: 3300, method: { kind: 'card', brand: null } })];
  refund = () => answer(202, { message: 'Refund issued.' });
  mockFetch.mockReset().mockImplementation(async (_url: string, init?: { method?: string }) => (init?.method === 'POST' ? refund() : answer(200, { payments, choiceRequired: payments.length > 1, ownBooking })));
  global.fetch = mockFetch as never;
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('shows date, method, amount and what is left, with nothing chosen', async () => {
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  expect(await ui.findByText('$44.00 · Visa card')).toBeTruthy();
  expect(ui.getByText('$44.00 · Card')).toBeTruthy();
  expect(ui.getByText(`Paid ${dayTime('2026-08-12T12:00:00.000Z')}`)).toBeTruthy();
  expect(ui.getByText('Can still be refunded: $33.00')).toBeTruthy();
  expect(ui.queryByTestId('refund-payment')).toBeNull();
});

it('says what is not known, and does not offer a payment with nothing left or a refund under way', async () => {
  payments = [payment(1, { paidAt: null, method: null }), payment(2, { remainingMinor: 0, refundedMinor: 4400 }), payment(3, { refundUnderWay: true, underWayMinor: 700 })];
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  expect(await ui.findByText('$44.00 · Payment method not known')).toBeTruthy();
  expect(ui.getByText(/time of payment not known/)).toBeTruthy();
  expect(ui.getByText(/A refund of \$7.00 is under way/)).toBeTruthy();
  for (const n of [2, 3]) {
    await fireEvent.press(ui.getByTestId(`payment-00000000-0000-4000-8000-00000000000${n}`));
    expect(ui.queryByTestId('refund-payment')).toBeNull();
  }
});

it('sends the chosen payment after a confirmation; its answer is lost, the booking is opened again, and only that refund can be asked about, under its key', async () => {
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  await fireEvent.press(await ui.findByTestId('payment-00000000-0000-4000-8000-000000000002'));
  const amount = ui.getByLabelText('Amount to refund');
  await fireEvent.changeText(amount, '33.01');
  await fireEvent.press(ui.getByTestId('refund-payment'));
  expect(ui.getByText('Enter an amount up to $33.00.')).toBeTruthy();
  expect(alert).not.toHaveBeenCalled();
  await fireEvent.changeText(amount, '33');
  await fireEvent.press(ui.getByTestId('refund-payment'));
  expect(alert.mock.calls[0][1]).toContain('$33.00 of the payment of $44.00');
  expect(refunds()).toEqual([]);
  refund = () => { throw new Error('Network error'); };
  await confirm();
  expect(ui.getByText(/^Rumazi did not answer, so this may or may not have been saved/)).toBeTruthy();
  await ui.unmount();
  payments = [payment(1), payment(2, { refundedMinor: 4400, refundNotReportedMinor: 3300, remainingMinor: 0 })];
  const next = await render(<BookingRefundPanel bookingId="b1" />);
  expect(await next.findByText(/not known whether the refund of \$33.00 was made/)).toBeTruthy();
  expect(next.getByText(/\$33.00 of it not booked yet/)).toBeTruthy();
  await fireEvent.press(next.getByTestId('payment-00000000-0000-4000-8000-000000000001'));
  expect(next.queryByTestId('refund-payment')).toBeNull();
  refund = () => answer(202, { message: 'Refund issued.' });
  await fireEvent.press(next.getByTestId('ask-again'));
  await waitFor(() => expect(next.getByText('Refund issued.')).toBeTruthy());
  await waitFor(() => expect(next.queryByTestId('ask-again')).toBeNull());
  const [a, b] = refunds();
  expect(a!.body).toEqual({ trigger: 'support_decision', paymentId: '00000000-0000-4000-8000-000000000002', amountMinor: 3300, seenRemainingMinor: 3300, seenFailedRefundIds: [] });
  expect(a!.url).toContain('/api/rent-a-buddy/bookings/b1/payment/refund');
  expect(a!.key).toMatch(/^refund-.{8,}/);
  expect(b).toEqual(a);
  expect(refunds()).toHaveLength(2);
});

it('after a refusal it shows what is left now, and the next request says that sum', async () => {
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  await fireEvent.press(await ui.findByTestId('payment-00000000-0000-4000-8000-000000000001'));
  await fireEvent.changeText(ui.getByLabelText('Amount to refund'), '5');
  refund = () => { payments = [payment(1, { refundedMinor: 1100, remainingMinor: 3300 })]; return answer(409, { error: 'payment_changed_since', message: 'Look at it again.' }); };
  await fireEvent.press(ui.getByTestId('refund-payment'));
  await confirm();
  expect(ui.getByText('Look at it again.')).toBeTruthy();
  await waitFor(() => expect(ui.getByText('Can still be refunded: $33.00')).toBeTruthy());
  await fireEvent.press(ui.getByTestId('refund-payment'));
  await confirm();
  expect(refunds().map((r) => r.body.seenRemainingMinor)).toEqual([4400, 3300]);
});

it('another payment or amount is another request, and a refusal is shown in the words of the server', async () => {
  refund = () => answer(409, { error: 'x', message: 'Nothing was refunded.' });
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  for (const [n, sum] of [[1, '5'], [2, '5'], [2, '6']] as const) {
    await fireEvent.press(await ui.findByTestId(`payment-00000000-0000-4000-8000-00000000000${n}`));
    await fireEvent.changeText(ui.getByLabelText('Amount to refund'), sum);
    await fireEvent.press(ui.getByTestId('refund-payment'));
    await confirm();
    expect(ui.getByText('Nothing was refunded.')).toBeTruthy();
  }
  expect(new Set(refunds().map((r) => r.key)).size).toBe(3);
});

it('an answer that does not say whether the refund was made keeps it open, and one that does closes it', async () => {
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  await fireEvent.press(await ui.findByTestId('payment-00000000-0000-4000-8000-000000000001'));
  await fireEvent.changeText(ui.getByLabelText('Amount to refund'), '12,50');
  refund = () => answer(503, { error: 'refund_failed', message: 'Not confirmed.', unresolved: 'refund_outcome_unknown' });
  await fireEvent.press(ui.getByTestId('refund-payment'));
  await confirm();
  for (const [status, body] of [[409, { error: 'refund_failed', unresolved: 'refund_outcome_unknown' }], [409, { error: 'refund_in_progress' }], [422, { error: 'refund_failed', unresolved: 'refund_outcome_unknown' }], [409, { error: 'prior_payout_review', unresolved: 'refund_outcome_unknown' }], [403, { error: 'forbidden' }], [403, { error: 'own_booking' }], [401, { error: 'unauthorized' }], [500, {}], [409, {}]] as const) {
    refund = () => answer(status, body);
    await fireEvent.press(await ui.findByTestId('ask-again'));
    await waitFor(() => expect(ui.getByText('Ask again')).toBeTruthy());
  }
  refund = () => answer(409, { error: 'payment_changed_since', message: 'Nothing was refunded.' });
  await fireEvent.press(ui.getByTestId('ask-again'));
  await waitFor(() => expect(ui.queryByTestId('ask-again')).toBeNull());
  expect(ui.getByText('Nothing was refunded.')).toBeTruthy();
  expect([refunds().length, new Set(refunds().map((r) => r.key)).size, new Set(refunds().map((r) => JSON.stringify(r.body))).size]).toEqual([11, 1, 1]);
});

it("the provider's final no to a refund that was asked about again closes it, and another one can be made", async () => {
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  await fireEvent.press(await ui.findByTestId('payment-00000000-0000-4000-8000-000000000001'));
  await fireEvent.changeText(ui.getByLabelText('Amount to refund'), '5');
  refund = () => { throw new Error('Network error'); };
  await fireEvent.press(ui.getByTestId('refund-payment'));
  await confirm();
  refund = () => answer(422, { error: 'refund_failed', message: 'The refund could not be issued.', reason: 'provider_rejected' });
  await fireEvent.press(await ui.findByTestId('ask-again'));
  await waitFor(() => expect(ui.queryByTestId('ask-again')).toBeNull());
  expect(ui.getByText('The refund could not be issued.')).toBeTruthy();
  await fireEvent.press(ui.getByTestId('payment-00000000-0000-4000-8000-000000000002'));
  expect(ui.getByTestId('refund-payment')).toBeTruthy();
});

it('what cannot be kept on the device is not sent, and what cannot be read there blocks a refund', async () => {
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  await fireEvent.press(await ui.findByTestId('payment-00000000-0000-4000-8000-000000000001'));
  await fireEvent.changeText(ui.getByLabelText('Amount to refund'), '5');
  await fireEvent.press(ui.getByTestId('refund-payment'));
  jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('full'));
  await confirm();
  expect(ui.getByText(/could not be noted on this device, so it was not sent/)).toBeTruthy();
  expect(refunds()).toEqual([]);
  await ui.unmount();
  await AsyncStorage.setItem('rab.openRefund.v1:b1', 'broken');
  const next = await render(<BookingRefundPanel bookingId="b1" />);
  expect(await next.findByText(/cannot say whether a refund of this booking is still open/)).toBeTruthy();
  expect(next.getByText('$44.00 · Visa card')).toBeTruthy();
  await fireEvent.press(next.getByTestId('payment-00000000-0000-4000-8000-000000000001'));
  expect(next.queryByTestId('refund-payment')).toBeNull();
});

it('a failed refund is shown with what was refunded since, is part of the question, and the request says that it was seen', async () => {
  payments = [payment(1, { failedRefunds: [{ refundId: 'f1', amountMinor: 1100, failedAt: '2026-08-13T12:00:00.000Z', refundedElsewhereSinceMinor: 1100 }] }), payment(2, { paidOutsideMinor: 900, confirmedOutsideMinor: 400 })];
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  expect(await ui.findByText('A refund of $11.00 failed and may still be owed. $11.00 was refunded on another payment since.')).toBeTruthy();
  expect(ui.getByText('Repaid another way: $4.00 confirmed, $5.00 entered but not confirmed')).toBeTruthy();
  await fireEvent.press(ui.getByTestId('payment-00000000-0000-4000-8000-000000000002'));
  await fireEvent.changeText(ui.getByLabelText('Amount to refund'), '5');
  await fireEvent.press(ui.getByTestId('refund-payment'));
  expect(alert.mock.calls[0][1]).toContain('perhaps in its place');
  await confirm();
  expect(refunds()[0]!.body.seenFailedRefundIds).toEqual(['f1']);
});

const failedOnce = (over: object = {}) => ({ refundId: 'f1', amountMinor: 1100, failedAt: '2026-08-13T12:00:00.000Z', refundedElsewhereSinceMinor: 0, ...over });
const refundOf = async (ui: Awaited<ReturnType<typeof render>>, n: number, sum: string) => {
  await fireEvent.press(await ui.findByTestId(`payment-00000000-0000-4000-8000-00000000000${n}`));
  await fireEvent.changeText(ui.getByLabelText('Amount to refund'), sum);
  await fireEvent.press(ui.getByTestId('refund-payment'));
  return alert.mock.calls.at(-1)![1] as string;
};

it('the traveller has the money of a refund that failed by bank transfer: the payment and the question say so, and the request says how much, also when it is asked about again', async () => {
  payments = [payment(1, { alreadyHasMinor: 0 }), payment(2, { remainingMinor: 2800, paidOutsideMinor: 1600, confirmedOutsideMinor: 1100, perhapsTwiceMinor: 0, alreadyHasMinor: 1100, failedRefunds: [failedOnce({ alreadyHasMinor: 1100 })] })];
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  expect(await ui.findByText('A refund of $11.00 failed, but the traveler has that money by bank transfer.')).toBeTruthy();
  expect(ui.getByText('Repaid another way: $11.00 confirmed, $5.00 entered but not confirmed')).toBeTruthy(); // the $5.00 for another refund, which Finance closed
  const before = ' A refund of $11.00 failed before, but the traveler has that money by bank transfer.';
  expect((await refundOf(ui, 1, '5')).endsWith(before)).toBe(true); // the other payment has nothing of it
  expect((await refundOf(ui, 2, '5')).endsWith(`${before} This refund comes on top of the $11.00 that the traveler already has by bank transfer.`)).toBe(true);
  refund = () => { throw new Error('Network error'); };
  await confirm();
  await ui.unmount();
  refund = () => answer(202, { message: 'Refund issued.' });
  const next = await render(<BookingRefundPanel bookingId="b1" />);
  await fireEvent.press(await next.findByTestId('ask-again'));
  await waitFor(() => expect(next.getByText('Refund issued.')).toBeTruthy());
  const [a, b] = refunds();
  expect([a!.body.paymentId.at(-1), a!.body.alreadyHasMinor, a!.body.seenFailedRefundIds]).toEqual(['2', 1100, ['f1']]);
  expect(b).toEqual(a);
});

it('the server refuses because the traveller has money that the list did not show yet: it is shown now, and the next request says that figure', async () => {
  const words = 'The traveller already has money of an earlier refund of this payment by bank transfer. Nothing was refunded. Finance settles that refund first, or support asks again and states how much the traveller already has.';
  payments = [payment(1, { alreadyHasMinor: 0, failedRefunds: [failedOnce({ alreadyHasMinor: 0 })] })];
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  expect(await refundOf(ui, 1, '5')).not.toContain('on top');
  refund = () => { payments = [payment(1, { paidOutsideMinor: 800, confirmedOutsideMinor: 800, alreadyHasMinor: 800, remainingMinor: 3600, failedRefunds: [failedOnce({ alreadyHasMinor: 800, refundedElsewhereSinceMinor: 200 })] })]; return answer(409, { error: 'already_has_money', message: words, hadMinor: 800, refundIds: ['f1'] }); };
  await confirm();
  expect(ui.getByText(words)).toBeTruthy();
  await waitFor(() => expect(ui.getByText('A refund of $11.00 failed. The traveler has $8.00 of it by bank transfer, and the rest may still be owed. $2.00 was refunded on another payment since.')).toBeTruthy());
  expect(ui.queryByTestId('ask-again')).toBeNull();
  refund = () => answer(202, { message: 'Refund issued.' });
  await fireEvent.press(ui.getByTestId('refund-payment'));
  expect(alert.mock.calls.at(-1)![1]).toContain('and the rest may still be owed, and $2.00 was refunded on another payment since, perhaps in its place. This refund comes on top of the $8.00 that the traveler already has by bank transfer.');
  await confirm();
  await waitFor(() => expect(ui.getByText('Refund issued.')).toBeTruthy());
  expect(refunds().map((r) => [r.body.alreadyHasMinor, r.body.seenRemainingMinor])).toEqual([[0, 4400], [800, 3600]]);
});

it('what was repaid another way is shown by what is known of it, also where an older server does not say', async () => {
  const twice = '$3.00 that the traveler may have twice, because that refund went through after all';
  payments = [payment(1, { paidOutsideMinor: 1200, confirmedOutsideMinor: 400, perhapsTwiceMinor: 300 }), payment(2, { paidOutsideMinor: 300, confirmedOutsideMinor: 0, perhapsTwiceMinor: 300 }),
    payment(3, { paidOutsideMinor: 700, confirmedOutsideMinor: 700, perhapsTwiceMinor: 0 }), payment(4, { paidOutsideMinor: 900 })];
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  await ui.findByTestId('payment-00000000-0000-4000-8000-000000000001');
  for (const text of [`$4.00 confirmed, $5.00 entered but not confirmed, ${twice}`, twice, '$7.00 confirmed', '$9.00 entered but not confirmed']) expect(ui.getByText(`Repaid another way: ${text}`)).toBeTruthy();
});

it('a booking of the administrator is refused in the words of the server, and leaves nothing open', async () => {
  refund = () => answer(403, { error: 'own_booking', message: 'Another administrator has to refund it.' });
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  await fireEvent.press(await ui.findByTestId('payment-00000000-0000-4000-8000-000000000001'));
  await fireEvent.changeText(ui.getByLabelText('Amount to refund'), '5');
  await fireEvent.press(ui.getByTestId('refund-payment'));
  await confirm();
  expect(ui.getByText('Another administrator has to refund it.')).toBeTruthy();
  expect(ui.queryByTestId('ask-again')).toBeNull();
});

it('a booking of the administrator: the payments are shown, the reason is given, and neither a refund nor asking again is offered', async () => {
  ownBooking = true;
  const open = JSON.stringify({ paymentId: 'p', amountMinor: 500, currency: 'USD', seenRemainingMinor: 4400, seenFailedRefundIds: [], requestKey: 'refund-of-another' });
  for (const kept of [null, open]) {
    if (kept) await AsyncStorage.setItem('rab.openRefund.v1:b1', kept);
    const ui = await render(<BookingRefundPanel bookingId="b1" />);
    expect(await ui.findByText('This is a booking of your own. Another administrator has to refund it.')).toBeTruthy();
    await fireEvent.press(ui.getByTestId('payment-00000000-0000-4000-8000-000000000001'));
    expect([ui.queryByTestId('refund-payment') !== null, ui.queryByTestId('ask-again') !== null]).toEqual([false, false]);
    expect(ui.queryByText(/Another administrator has to ask again about it/) !== null).toBe(kept !== null);
    await ui.unmount();
  }
  expect(await AsyncStorage.getItem('rab.openRefund.v1:b1')).toBe(open);
  expect(refunds()).toEqual([]);
});

it('payments that cannot be read are an error, not a booking without payments', async () => {
  mockFetch.mockImplementation(async () => answer(503, { message: 'Could not be read.' }));
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  expect(await ui.findByText('Could not be read.')).toBeTruthy();
  expect(ui.getByText('Try again')).toBeTruthy();
  expect(ui.queryByText('No payment was taken.')).toBeNull();
});

it('amounts follow the currency', () => {
  expect([toMinor('33', 'USD'), toMinor('33.5', 'USD'), toMinor('0.05', 'USD'), toMinor('12,50', 'USD'), toMinor('500', 'JPY')]).toEqual([3300, 3350, 5, 1250, 500]);
  expect(['', '0', '-1', '1.005', '1,234', '1,234.50', 'x'].map((x) => toMinor(x, 'USD'))).toEqual([null, null, null, null, null, null, null]);
  expect(toMinor('5.5', 'JPY')).toBeNull();
});

it('amounts have the server\'s decimals, whatever the device\'s Intl says of them (an iPhone 2 for IDR, Node 0)', async () => {
  expect([toMinor('150000', 'IDR'), toMinor('150000.50', 'IDR')]).toEqual([15000000, 15000050]);
  payments = [payment(1, { currency: 'IDR', amountMinor: 15000000, remainingMinor: 15000000 })];
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  expect(await ui.findByText(/^IDR\s150,000\.00 · Visa card$/)).toBeTruthy();
});
