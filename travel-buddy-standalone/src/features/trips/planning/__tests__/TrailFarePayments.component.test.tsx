/**
 * The fare payment screen when something goes wrong around a tap: a second tap,
 * a lost reply, a restart, another account. The rule under test is the same each
 * time: one tap sends at most one command, and what is shown comes from a read.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { captureMessagingOwnerRequest } from '../../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../../../../services/ownedApiRequest.ts';
import { noteDiscoveryViewer } from '../../../../services/discoveryViewerScope.ts';
import { TripFareFollowup, TrailFarePayments } from '../TrailFarePayments.tsx';

jest.mock('../../../../services/messagingOwnerRequest', () => ({
  ...jest.requireActual('../../../../services/messagingOwnerRequest'), captureMessagingOwnerRequest: jest.fn(),
}));
jest.mock('../../../../services/ownedApiRequest', () => ({
  ...jest.requireActual('../../../../services/ownedApiRequest'), fetchOwnedApi: jest.fn(),
}));

const uid = (n: number) => 'af000000-0000-4000-8000-' + String(n).padStart(12, '0');
const trip = uid(4), request = uid(1), ana = uid(5), ben = uid(6);
const held = { id: uid(22), request, line: 0, provider: 'Test transit', amount: 1200, currency: 'USD', withdrawn: false, state: 'held', processorExposure: 1200, can_capture: true };
const captured = { ...held, state: 'captured', can_capture: false, captured: 1200, refunded: 0 };
const unknown = { ...held, state: 'reconciling', can_capture: false };
const call = jest.mocked(fetchOwnedApi);
const ok = (...instructions: object[]) => ({ ok: true, status: 200, json: async () => ({ instructions, next: null }) });
const writes = () => call.mock.calls.filter(([, o]) => o?.method === 'POST').map(([, o]) => o!.body);
const reads = () => call.mock.calls.filter(([, o]) => o?.method !== 'POST').length;
const button = (name: string) => screen.findByRole('button', { name });
const PAY = 'Pay held fare USD 12.00', HISTORY = 'My fare payment history', LOST = 'The reply was interrupted. Check the recorded status below.';
const pay = { action: 'capture', instruction: held.id };
/** Two taps before the screen can render the first. */
const twice = (on: Parameters<typeof fireEvent.press>[0]) => act(async () => { void fireEvent.press(on); void fireEvent.press(on); });
/** A reply that arrives when the test says so. */
function later<T>() {
  let resolve!: (v: T) => void, reject!: (e: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
let signedIn = { ownerId: ana, sessionId: uid(11) };

beforeEach(() => {
  signedIn = { ownerId: ana, sessionId: uid(11) };
  noteDiscoveryViewer('u:' + ana);
  call.mockReset();
  jest.mocked(captureMessagingOwnerRequest).mockImplementation(() => {
    const mine = signedIn;
    let active = true;
    return { ...mine, isCurrent: () => active && signedIn === mine, invalidate: () => { active = false; } };
  });
});
const screenFor = () => <TrailFarePayments base={'/api/trips/' + trip + '/plan/whole-trails'}/>;
async function open(...rows: object[]) {
  call.mockResolvedValueOnce(ok(...rows) as never);
  await render(screenFor());
  await fireEvent.press(await button(HISTORY));
}

it('two taps on Pay send one command, and the payment is not shown as taken before the read says so', async () => {
  await open(held);
  const reply = later<never>();
  call.mockReturnValueOnce(reply.promise).mockResolvedValueOnce(ok(captured) as never);
  const tap = await button(PAY);
  await twice(tap);
  expect(writes()).toEqual([pay]);
  expect(screen.queryByText('Payment captured')).toBeNull();
  expect(screen.queryByRole('button', { name: PAY })).toBeNull();
  await fireEvent.press(await button(HISTORY)); // refreshing while the payment is on its way starts nothing
  expect(reads()).toBe(1);
  await act(async () => reply.resolve({ ok: true, status: 200, json: async () => ({ state: 'captured' }) } as never));
  expect(await screen.findByText('Payment captured')).toBeTruthy();
  expect(writes()).toHaveLength(1);
});

it('a lost reply reads the record first, and offers Pay again only when the record says the money was not taken', async () => {
  await open(held);
  call.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(ok(unknown) as never);
  await fireEvent.press(await button(PAY));
  expect(await screen.findByText('Checking the payment outcome')).toBeTruthy();
  expect(screen.getByText(LOST)).toBeTruthy();
  expect(screen.queryByRole('button', { name: PAY })).toBeNull();
  call.mockResolvedValueOnce(ok(held) as never);
  await fireEvent.press(await button(HISTORY));
  expect(await button(PAY)).toBeTruthy();
  expect(writes()).toEqual([pay]);
});

it('when the reply and the read after it are both lost, nothing can be paid until a read succeeds', async () => {
  await open(held);
  call.mockRejectedValueOnce(new Error('lost')).mockRejectedValueOnce(new Error('offline'));
  await fireEvent.press(await button(PAY));
  await screen.findByText(/Current fare details are unavailable/);
  expect(screen.queryByRole('button', { name: PAY })).toBeNull();
  call.mockResolvedValueOnce(ok(captured) as never);
  await fireEvent.press(await button(HISTORY));
  expect(await screen.findByText('Payment captured')).toBeTruthy();
  expect(screen.queryByRole('button', { name: PAY })).toBeNull();
  expect(writes()).toHaveLength(1);
});

it('a restart while the payment is on its way keeps no memory of it: the new screen shows the record', async () => {
  await open(held);
  const reply = later<never>();
  call.mockReturnValueOnce(reply.promise);
  await fireEvent.press(await button(PAY));
  await screen.unmount();
  await act(async () => reply.resolve({ ok: true, status: 200, json: async () => ({ state: 'captured' }) } as never));
  expect(reads()).toBe(1);
  await open(unknown);
  expect(await screen.findByText('Checking the payment outcome')).toBeTruthy();
  expect(screen.queryByRole('button', { name: PAY })).toBeNull();
  expect(writes()).toHaveLength(1);
});

it('another account signs in while the payment is on its way: it sees nothing of the first, and the first sends nothing more', async () => {
  call.mockResolvedValueOnce(ok(held) as never);
  await render(screenFor());
  await fireEvent.press(await button(HISTORY));
  const reply = later<never>();
  call.mockReturnValueOnce(reply.promise);
  await fireEvent.press(await button(PAY));
  signedIn = { ownerId: ben, sessionId: uid(12) };
  await act(async () => reply.resolve({ ok: true, status: 200, json: async () => ({ state: 'captured' }) } as never));
  expect(reads()).toBe(1);
  for (const text of [/USD 12\.00/, 'Payment captured', 'Funds held', LOST]) expect(screen.queryByText(text)).toBeNull();
  expect(writes()).toHaveLength(1);
});

it('a button left from the previous account sends nothing after the account changes', async () => {
  await open(held);
  const tap = await button(PAY);
  signedIn = { ownerId: ben, sessionId: uid(12) };
  await fireEvent.press(tap);
  await waitFor(() => expect(screen.queryByText(/USD 12\.00/)).toBeNull());
  expect(writes()).toEqual([]);
});

it('the trip screen gives a new account its own empty fares, and the new account can still use it', async () => {
  call.mockResolvedValueOnce(ok(captured) as never);
  await render(<TripFareFollowup tripId={trip}/>);
  await fireEvent.press(await button('Review my post-trip fares'));
  expect(await screen.findByText('Payment captured')).toBeTruthy();
  signedIn = { ownerId: ben, sessionId: uid(12) };
  await act(async () => { noteDiscoveryViewer('u:' + ben); });
  expect(screen.queryByText('Payment captured')).toBeNull();
  call.mockResolvedValueOnce(ok() as never);
  await fireEvent.press(await button('Review my post-trip fares'));
  expect(await screen.findByText('No fare payment permissions recorded.')).toBeTruthy();
});

describe('a payment that was started and has no outcome yet', () => {
  const started = { ...held, capture_pending: true };
  const STARTED = /was started and its outcome is not confirmed yet/, WITHDRAW = /^Withdraw fare permission/;

  it('says so, does not offer a withdrawal that cannot be confirmed, and still offers the same payment again', async () => {
    await open(started);
    expect(await screen.findByText(STARTED)).toBeTruthy();
    expect(screen.queryByRole('button', { name: WITHDRAW })).toBeNull();
    expect(await button(PAY)).toBeTruthy();
    call.mockResolvedValueOnce(ok({ ...captured, capture_pending: false }) as never);
    await fireEvent.press(await button(HISTORY));
    expect(await screen.findByText('Payment captured')).toBeTruthy();
    expect(screen.queryByText(STARTED)).toBeNull();
    expect(screen.getByRole('button', { name: WITHDRAW })).toBeTruthy();
  });

  it('a withdrawal that arrives after the payment started is reported as not confirmed, from the record read after it', async () => {
    await open(held);
    expect(screen.queryByText(STARTED)).toBeNull();
    call.mockResolvedValueOnce({ ok: false, status: 409 } as never).mockResolvedValueOnce(ok(started) as never);
    await fireEvent.press(await screen.findByRole('button', { name: WITHDRAW }));
    expect(await screen.findByText('Your withdrawal was not confirmed. This payment was already started.')).toBeTruthy();
    expect(screen.getByText(STARTED)).toBeTruthy();
    expect(screen.queryByText('Permission withdrawn')).toBeNull();
    expect(writes()).toEqual([{ action: 'withdraw', instruction: held.id }]);
  });

  it('any other refusal keeps its own wording', async () => {
    await open(held);
    call.mockResolvedValueOnce({ ok: false, status: 409 } as never).mockResolvedValueOnce(ok(held) as never);
    await fireEvent.press(await screen.findByRole('button', { name: WITHDRAW }));
    expect(await screen.findByText('The fare decision was refused. Review the current details.')).toBeTruthy();
  });
});

describe('a held payment that cannot be taken', () => {
  const because = (capture_blocked: string, more: object = {}) => ({ ...held, captured: 0, refunded: 0, can_capture: false, capture_blocked, ...more });
  const ENDS = ' The hold ends when it expires, or when Test transit releases it and you ask for that here.';
  const CHANGED = '. What was agreed has changed since you approved it.';
  const NOT_NOW = " now. An approval may be missing, somebody's plans may have changed, or the plan may be closed.";

  it('does not describe a refused new hold as money already held', async () => {
    await open({ ...held, state: 'authorized_by_payer', can_place_hold: false, can_capture: false, hold_blocked: 'terms_changed' });
    expect(await screen.findByText('You cannot place this hold' + CHANGED)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Place fare hold/ })).toBeNull();
    expect(screen.queryByText(/The hold ends when/)).toBeNull();
  });

  it.each([
    ['terms_changed', {}, 'You cannot pay this' + CHANGED + ENDS],
    ['expired', {}, 'You cannot pay this. The time for it has passed.' + ENDS],
    ['not_now', {}, 'You cannot pay this' + NOT_NOW + ENDS],
    ['terms_changed', { capture_pending: true }, 'You cannot try this again' + CHANGED + ENDS],
    ['not_now', { capture_pending: true }, 'You cannot try this again' + NOT_NOW + ENDS],
    ['terms_changed', { can_void: true }, 'You cannot pay this' + CHANGED + ' Test transit has released it. Ask for the release below to end the hold.'],
  ])('%s %j: says why and what ends the hold, and offers no payment that would be refused', async (reason, more, text) => {
    await open(because(reason, more));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: PAY })).toBeNull();
    expect(!!screen.queryByText(/It may still go through\./)).toBe('capture_pending' in more);
    expect(!!screen.queryByRole('button', { name: /^Request release of fare hold/ })).toBe('can_void' in more);
  });

  it('is offered again once the record allows it, and a reason this version does not know does not hide the history', async () => {
    await open(because('not_now'), { ...because('something newer'), id: uid(23), provider: 'Other transit' });
    expect(await screen.findAllByText(/^You cannot pay this/)).toHaveLength(1);
    expect(screen.getByText(/^Other transit/)).toBeTruthy();
    call.mockResolvedValueOnce(ok(held) as never);
    await fireEvent.press(await button(HISTORY));
    expect(await button(PAY)).toBeTruthy();
    expect(screen.queryByText(/^You cannot/)).toBeNull();
  });

  it('a release that met a payment already taken is not shown as still on its way', async () => {
    const ASKED = 'Release of the uncaptured payment requested', TAKEN = 'A release was requested, but the payment was taken.';
    const asked = { ...held, captured: 0, refunded: 0, can_capture: false, withdrawn: true, void_requested: true };
    await open(asked, { ...asked, id: uid(23), state: 'canceled', processorExposure: 0 });
    expect(await screen.findAllByText(ASKED)).toHaveLength(2);
    expect(screen.queryByText(TAKEN)).toBeNull();
    const { captured: _, refunded: __, ...unread } = asked;
    call.mockResolvedValueOnce(ok({ ...captured, withdrawn: true, void_requested: true },
      { ...unread, id: uid(23), state: 'reconciling', last_verified: { at: '2026-12-18T10:00:00Z', captured: 1200, refunded: 0 } }) as never);
    await fireEvent.press(await button(HISTORY));
    expect(await screen.findAllByText(TAKEN)).toHaveLength(2);
    expect(screen.queryByText(ASKED)).toBeNull();
  });
});
