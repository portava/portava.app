/**
 * The traveller's refund request (owner decision, 2026-12-18): what the page says about the payment is what the
 * server knows, one intention is one request, and a lost reply is never called a failure or a success.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import RefundRequest from '../refund-request';
import * as api from '../../../src/services/rentABuddy';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: jest.fn(),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../../src/hooks/useBottomInset', () => ({ ...jest.requireActual('../../../src/hooks/useBottomInset'), usePlainBottomInset: () => 100 }));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'), getRefundRequest: jest.fn(), submitRefundRequest: jest.fn(),
}));

const read = api.getRefundRequest as unknown as jest.Mock, send = api.submitRefundRequest as unknown as jest.Mock;
const view = (over: object = {}) => ({ ok: true, data: { payment: 'pending', bookingCancelled: true, request: null, mayAsk: true, windowHours: 72, ...over } });
const request = (progress: string, over: object = {}) => ({ id: 'r-1', createdAt: '2026-12-18T10:00:00.000Z', details: 'Reason: The booking was cancelled', progress, ...over });
const lost = { ok: false, error: 'Network request failed', transportFailed: true };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const button = (name: string) => screen.getByRole('button', { name });
const open = async (first: unknown = view()) => { read.mockResolvedValue(first); const v = await render(<RefundRequest />); await settle(); return v; };

beforeEach(() => {
  jest.clearAllMocks(); read.mockReset(); send.mockReset();
  (router.canGoBack as jest.Mock).mockReturnValue(true);
  (useLocalSearchParams as jest.Mock).mockReturnValue({ bookingId: 'bk-1' });
});

describe('what it says about the payment', () => {
  const CLAIMS = /was cancelled by the payment provider|money was returned|No payment was started/;
  it.each([
    ['none', /^No payment was started in the app/, true],
    ['ended', /^The payment for this booking was cancelled by the payment provider\. No money was taken\.$/, true],
    ['returned', /was taken and the money was returned\.$/, true],
    ['pending', /still pending and may still go through\. It was not cancelled or refunded\.$/, false],
    ['captured', /was taken and has not been fully refunded\.$/, false],
    ['captured_and_pending', /has not been fully refunded\. Another payment for it is still pending/, false],
    ['returned_and_pending', /money was returned\. Another payment for it is still pending and may still go through/, null],
    ['unknown', /^We could not check the payment.*may still go through\.$/, false],
    ['a word of a later version', /^We could not check the payment.*may still go through\.$/, false],
  ])('%s', async (payment, words, settled) => {
    await open(view({ payment }));
    expect(screen.getByText(words)).toBeTruthy();
    if (settled === false) expect(screen.queryByText(CLAIMS)).toBeNull();
  });

  it.each([
    ['captured', 'by_itself', /has not been fully refunded\. Your Buddy cancelled, so the money that was taken is being returned to you\. You do not need to ask for it\.$/],
    ['captured_and_pending', 'by_itself', /may also go through\. Your Buddy cancelled, so the money that was taken is being returned to you/],
    ['captured', 'support', /Your Buddy cancelled\. Our support team checks this payment before any money is returned\. You do not need to ask for it\.$/],
    ['captured', 'a word of a later version', /has not been fully refunded\.$/],
    ['returned', 'by_itself', /was taken and the money was returned\.$/],
    ['pending', 'by_itself', /It was not cancelled or refunded\.$/],
  ])('the Buddy cancelled, the payment is %s and the money goes back %s', async (payment, moneyBack, words) => {
    await open(view({ payment, moneyBack }));
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByText(CLAIMS) === null).toBe(payment !== 'returned');
  });

  it.each([
    ['waiting', /waiting for the payment provider to confirm/], ['support', /support team has your request and will decide/], ['something new', /support team has your request/],
  ])('a request that is %s cannot be sent twice, and can be checked again', async (progress, words) => {
    await open(view({ request: request(progress), mayAsk: false }));
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
    expect(screen.queryByText(/hours after the booking was completed/)).toBeNull();
    read.mockResolvedValue(view({ payment: 'ended', request: request('finished') }));
    await fireEvent.press(button('Check again'));
    await settle();
    expect(screen.getByText(/was cancelled by the payment provider\. No money was taken/)).toBeTruthy();
    expect(screen.getByText(/This request is closed/)).toBeTruthy();
  });

  it.each([
    ['returned', true], ['ended', true], ['none', true], ['captured', false], ['pending', false], ['returned_and_pending', false], ['unknown', false], ['a word of a later version', false],
  ])('support has it and the payment is %s: what is left to decide is said only while something is', async (payment, settled) => {
    await open(view({ payment, request: request('support'), mayAsk: false }));
    expect(!!screen.queryByText(/support team has your request and will decide/)).toBe(!settled);
    expect(!!screen.queryByText('Our support team has your request. The payment above shows what is certain by now. They will close the request, or answer what is still open.')).toBe(settled);
  });

  it('a check that fails keeps the latest known state and says that it may be old', async () => {
    await open(view({ request: request('waiting'), mayAsk: false }));
    read.mockResolvedValue(lost);
    await fireEvent.press(button('Check again'));
    await settle();
    expect(screen.getByText(/could not check again\. What you see may be out of date/)).toBeTruthy();
    expect(screen.getByText(/still pending and may still go through/)).toBeTruthy();
  });
});

describe('sending it', () => {
  it('needs a reason, sends it once for two taps, and shows what the server answers', async () => {
    await open();
    await fireEvent.press(button('Send request'));
    expect(send).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('The booking was cancelled'));
    await fireEvent.changeText(screen.getByLabelText('What happened'), '  Plans changed.  ');
    let answer!: (v: unknown) => void;
    send.mockReturnValue(new Promise((r) => { answer = r; }));
    const press = button('Send request');
    await act(async () => { void fireEvent.press(press); void fireEvent.press(press); });
    expect(send.mock.calls).toEqual([['bk-1', { reason: 'cancelled', details: 'Plans changed.', after: null }]]);
    expect(screen.queryByText(/received/)).toBeNull();
    await act(async () => { answer(view({ request: request('waiting'), mayAsk: false })); });
    expect(screen.getByText('Your request was received.')).toBeTruthy();
    expect(screen.getByText(/waiting for the payment provider to confirm/)).toBeTruthy();
    expect(screen.getByText(/It was not cancelled or refunded/)).toBeTruthy();
  });

  it.each([
    ['is still under way', { request: request('support'), mayAsk: false }, 'What you wrote could not be added to the request you already have. Contact support if they need to know it.'],
    ['was closed meanwhile', { payment: 'returned', request: request('finished') }, 'What you wrote was not sent, because your last request was closed in the meantime. Look at what happened, and send it again if you still need to.'],
  ])('the words did not get into a request that %s: it says so, and they are not lost', async (_, over, words) => {
    await open(view({ request: request('finished', { id: 'r-0' }) }));
    await fireEvent.press(screen.getByText('The Buddy did not come'));
    await fireEvent.changeText(screen.getByLabelText('What happened'), 'I waited an hour.');
    send.mockResolvedValue(view({ ...over, received: false }));
    await fireEvent.press(button('Send request'));
    await settle();
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByText('Your request was received.')).toBeNull();
    if ('mayAsk' in over) return;
    expect(screen.getByLabelText('What happened').props.value).toBe('I waited an hour.');
    send.mockResolvedValue(view({ request: request('support', { id: 'r-2' }), mayAsk: false, received: true }));
    await fireEvent.press(button('Send request'));
    await settle();
    expect(send.mock.calls[1]).toEqual(['bk-1', { reason: 'no_show', details: 'I waited an hour.', after: 'r-1' }]);
    expect(screen.getByText('Your request was received.')).toBeTruthy();
  });

  it('something else needs words', async () => {
    await open();
    await fireEvent.press(screen.getByText('Something else'));
    expect(screen.getByText('Please say what happened.')).toBeTruthy();
    await fireEvent.press(button('Send request'));
    expect(send).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('What happened'), 'Charged twice.');
    send.mockResolvedValue(view({ request: request('support'), mayAsk: false }));
    await fireEvent.press(button('Send request'));
    await settle();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('names the finished request it follows', async () => {
    await open(view({ payment: 'returned', request: request('finished') }));
    expect(screen.getByText('Ask again')).toBeTruthy();
    await fireEvent.press(screen.getByText('The amount or the number of payments is wrong'));
    send.mockResolvedValue(view({ request: request('support', { id: 'r-2' }), mayAsk: false }));
    await fireEvent.press(button('Send request'));
    await settle();
    expect(send.mock.calls[0][1]).toEqual({ reason: 'wrong_charge', details: '', after: 'r-1' });
  });

  it.each([
    ['was stored', view({ request: request('waiting'), mayAsk: false }), /If your request is not shown here, send it again/, 0],
    ['was not stored', view(), /If your request is not shown here, send it again/, 1],
    ['cannot be read either', lost, /may have been received\. Check again before you send it again/, 1],
  ])('a lost reply: the page is read again, and the request %s', async (_, now, words, sendButtons) => {
    await open();
    await fireEvent.press(screen.getByText('The Buddy did not come'));
    send.mockResolvedValue(lost); read.mockResolvedValue(now);
    await fireEvent.press(button('Send request'));
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByText('Your request was received.')).toBeNull();
    expect(screen.queryAllByRole('button', { name: 'Send request' })).toHaveLength(sendButtons);
  });

  it('a refusal is a refusal: what was written stays', async () => {
    await open();
    await fireEvent.press(screen.getByText('The Buddy did not come'));
    await fireEvent.changeText(screen.getByLabelText('What happened'), 'I waited an hour.');
    send.mockResolvedValue({ ok: false, error: 'degraded_unavailable', httpStatus: 503 });
    await fireEvent.press(button('Send request'));
    await settle();
    expect(screen.queryByText(/degraded_unavailable/)).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByLabelText('What happened').props.value).toBe('I waited an hour.');
    expect(button('Send request').props.accessibilityState).toMatchObject({ disabled: false });
  });

  it('too late: says until when, and offers no form', async () => {
    await open();
    await fireEvent.press(screen.getByText('The Buddy did not come'));
    send.mockResolvedValue({ ok: false, error: 'report_window_expired', httpStatus: 409 });
    read.mockResolvedValue(view({ payment: 'captured', bookingCancelled: false, mayAsk: false }));
    await fireEvent.press(button('Send request'));
    await settle();
    expect(screen.getByText('A refund can be asked for until 72 hours after the booking was completed.')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('says that a booking that still stands is not cancelled by this', async () => {
    const first = await open(view({ bookingCancelled: false }));
    expect(screen.getByText(/This does not cancel your booking/)).toBeTruthy();
    await first.unmount();
    await open();
    expect(screen.queryByText(/This does not cancel your booking/)).toBeNull();
  });
});

describe('the page itself', () => {
  it('cannot be read: says nothing about the payment, and tries again', async () => {
    await open(lost);
    expect(screen.queryByText(/payment for this booking/)).toBeNull();
    read.mockResolvedValue(view());
    await fireEvent.press(screen.getByText(/try again|retry/i));
    await settle();
    expect(screen.getByText(/still pending/)).toBeTruthy();
  });

  it('is for the traveler', async () => {
    await open({ ok: false, error: 'forbidden', httpStatus: 403 });
    expect(screen.getByText('Only the traveler on this booking can ask for a refund.')).toBeTruthy();
  });

  it('an answer about another booking is not shown on this one', async () => {
    let first!: (v: unknown) => void;
    read.mockReturnValueOnce(new Promise((r) => { first = r; })).mockResolvedValue(view({ payment: 'captured' }));
    const page = await render(<RefundRequest />);
    (useLocalSearchParams as jest.Mock).mockReturnValue({ bookingId: 'bk-2' });
    await page.rerender(<RefundRequest />);
    await settle();
    await act(async () => { first(view({ payment: 'returned' })); });
    expect(read.mock.calls).toEqual([['bk-1'], ['bk-2']]);
    expect(screen.getByText(/has not been fully refunded/)).toBeTruthy();
    expect(screen.queryByText(/money was returned/)).toBeNull();
  });

  it('goes back to the booking, also when it was opened on its own', async () => {
    await open();
    await fireEvent.press(button('Back'));
    expect(router.back).toHaveBeenCalledTimes(1);
    (router.canGoBack as jest.Mock).mockReturnValue(false);
    await fireEvent.press(button('Back'));
    expect(router.replace).toHaveBeenCalledWith({ pathname: '/(rent-a-buddy)/booking/[id]', params: { id: 'bk-1' } });
  });
});
