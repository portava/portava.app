/** Support sees every payment of a booking and says which one is refunded. Nothing is chosen beforehand, and nothing is sent without a confirmation. */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

const mockFetch = jest.fn();
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => 'synthetic-token' }));

import { BookingRefundPanel, toMinor } from '../BookingRefundPanel.tsx';

const payment = (n: number, over: object = {}) => ({
  paymentId: `00000000-0000-4000-8000-00000000000${n}`, state: 'succeeded', paidAt: `2026-08-1${n}T12:00:00.000Z`, startedAt: '2026-08-10T12:00:00.000Z', method: { kind: 'card', brand: 'visa' },
  currency: 'USD', amountMinor: 4400, refundedMinor: 0, paidOutsideMinor: 0, refundUnderWay: false, remainingMinor: 4400, inPayout: false, ...over,
});
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
let payments: object[], refund: () => unknown, alert: jest.SpyInstance;
const refunds = () => mockFetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => ({ url, body: JSON.parse(init.body), key: init.headers['Idempotency-Key'] }));
const confirm = async () => { const buttons = alert.mock.calls.at(-1)![2]; await act(async () => { buttons.find((b: { text: string }) => b.text === 'Refund').onPress(); }); };

beforeEach(() => {
  payments = [payment(1), payment(2, { refundedMinor: 1100, remainingMinor: 3300, method: { kind: 'card', brand: null } })];
  refund = () => answer(202, { message: 'Refund issued.' });
  mockFetch.mockReset().mockImplementation(async (_url: string, init?: { method?: string }) => (init?.method === 'POST' ? refund() : answer(200, { payments, choiceRequired: payments.length > 1 })));
  global.fetch = mockFetch as never;
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('shows date, method, amount and what is left, with nothing chosen', async () => {
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  expect(await ui.findByText('$44.00 · Visa card')).toBeTruthy();
  expect(ui.getByText('$44.00 · Card')).toBeTruthy();
  expect(ui.getByText(`Paid ${new Date('2026-08-12T12:00:00.000Z').toLocaleString()}`)).toBeTruthy();
  expect(ui.getByText('Can still be refunded: $33.00')).toBeTruthy();
  expect(ui.queryByTestId('refund-payment')).toBeNull();
});

it('says what is not known, and does not offer a payment with nothing left or a refund under way', async () => {
  payments = [payment(1, { paidAt: null, method: null }), payment(2, { remainingMinor: 0, refundedMinor: 4400 }), payment(3, { refundUnderWay: true })];
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  expect(await ui.findByText('$44.00 · Payment method not known')).toBeTruthy();
  expect(ui.getByText(/time of payment not known/)).toBeTruthy();
  for (const n of [2, 3]) {
    await fireEvent.press(ui.getByTestId(`payment-00000000-0000-4000-8000-00000000000${n}`));
    expect(ui.queryByTestId('refund-payment')).toBeNull();
  }
});

it('sends the chosen payment after a confirmation, and an answer that was lost is asked for again under the same key', async () => {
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
  expect(ui.getByText('Network error')).toBeTruthy();
  refund = () => answer(202, { message: 'Refund issued.' });
  await fireEvent.press(ui.getByTestId('refund-payment'));
  await confirm();
  await waitFor(() => expect(ui.getByText('Refund issued.')).toBeTruthy());
  const [a, b] = refunds();
  expect(a!.body).toEqual({ trigger: 'support_decision', paymentId: '00000000-0000-4000-8000-000000000002', amountMinor: 3300 });
  expect(a!.url).toContain('/api/rent-a-buddy/bookings/b1/payment/refund');
  expect(a!.key).toMatch(/^refund-.{8,}/);
  expect(b).toEqual(a);
  expect(ui.queryByTestId('refund-payment')).toBeNull();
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

it('payments that cannot be read are an error, not a booking without payments', async () => {
  mockFetch.mockImplementation(async () => answer(503, { message: 'Could not be read.' }));
  const ui = await render(<BookingRefundPanel bookingId="b1" />);
  expect(await ui.findByText('Could not be read. Tap to try again.')).toBeTruthy();
  expect(ui.queryByText('No payment was taken.')).toBeNull();
});

it('amounts follow the currency', () => {
  expect([toMinor('33', 'USD'), toMinor('33.5', 'USD'), toMinor('0.05', 'USD'), toMinor('500', 'JPY')]).toEqual([3300, 3350, 5, 500]);
  expect(['', '0', '-1', '1.005', '1,5', 'x'].map((x) => toMinor(x, 'USD'))).toEqual([null, null, null, null, null, null]);
  expect(toMinor('5.5', 'JPY')).toBeNull();
});
