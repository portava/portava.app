/**
 * The fare payment screen when something goes wrong around a tap: a second tap,
 * a lost reply, a restart, another account. The rule under test is the same each
 * time: one tap sends at most one command, and what is shown comes from a read.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { captureMessagingOwnerRequest } from '../../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi, RequestNotSentError } from '../../../../services/ownedApiRequest.ts';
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
const button = (name: string | RegExp) => screen.findByRole('button', { name });
const PAY = 'Pay held fare USD 12.00', HISTORY = 'My fare payment history', LOST = 'The reply was interrupted. Check the recorded status below.';
const UNSENT = 'Your request was not sent, so nothing was changed. Check the recorded status below before trying again.';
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

it('a payment that was never sent says so, is not sent again by itself, and can be paid after the read', async () => {
  await open(held);
  call.mockRejectedValueOnce(new RequestNotSentError('Request timed out. Try again.')).mockResolvedValueOnce(ok(held) as never);
  await fireEvent.press(await button(PAY));
  expect(await screen.findByText(UNSENT)).toBeTruthy();
  expect(screen.queryByText(LOST)).toBeNull();
  expect(await button(PAY)).toBeTruthy();
  expect(writes()).toEqual([pay]);
});

it('when a payment was never sent and the read after it fails, nothing can be paid until a read succeeds', async () => {
  await open(held);
  call.mockRejectedValueOnce(new RequestNotSentError('Request timed out. Try again.')).mockRejectedValueOnce(new Error('offline'));
  await fireEvent.press(await button(PAY));
  await screen.findByText(/Current fare details are unavailable/);
  expect(screen.queryByRole('button', { name: PAY })).toBeNull();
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

it('a screen that shows nothing else reads the payments at once, and offers no new payment there', async () => {
  call.mockResolvedValueOnce(ok({ ...held, can_place_hold: true }) as never);
  await render(<TripFareFollowup tripId={trip} open/>);
  expect(await screen.findByText('Funds held')).toBeTruthy();
  expect(reads()).toBe(1);
  expect(screen.queryByRole('button', { name: PAY })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Place fare hold/ })).toBeNull();
  expect(screen.getByRole('button', { name: /^Withdraw fare permission/ })).toBeTruthy();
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
    expect(screen.queryByRole('button', { name: WITHDRAW })).toBeNull(); // there is nothing left to withdraw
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

  it.each([['already_charged', 'This payment was already charged, so it cannot be withdrawn. Only a refund can return the money.'], ['payments_paused', 'New payments are paused for a short time. This request reserved and charged nothing. Check the recorded status below, and try again later.'], ['payments_unknown', 'New payments are paused for a short time. This request reserved and charged nothing. Check the recorded status below, and try again later.'], ['something newer', 'The fare decision was refused. Review the current details.']])('a refusal (%s) says why where that is known', async (reason, text) => {
    await open(held);
    call.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: 'conflict', reason }) } as never).mockResolvedValueOnce(ok(held) as never);
    await fireEvent.press(await screen.findByRole('button', { name: WITHDRAW }));
    expect(await screen.findByText(text)).toBeTruthy();
  });
});

describe('a held payment that cannot be taken', () => {
  const because = (capture_blocked: string, more: object = {}) => ({ ...held, captured: 0, refunded: 0, can_capture: false, hold: 'held', capture_blocked, ...more });
  const ENDS = ' Withdraw your permission below to release the hold.', ASK = ' You can ask to cancel this payment below.', WAIT = ' It stays pending until its outcome is confirmed.';
  const CHANGED = '. What was agreed has changed since you approved it.';
  const SHARE = "Somebody else's payment for this fare has ended, so it cannot be booked any more. It takes new fares.";
  const NOT_NOW = " now. An approval may be missing, somebody's plans may have changed, the plan may be closed, or the carrier may not confirm this fare at the moment.";
  const UNSETTLED = "Somebody else's payment for this fare is being cancelled or refunded, and it is not known yet whether that goes through.", GO_ON = UNSETTLED + ' If their payment stands after all, you can go on.';

  it('does not describe a refused new hold as money already held', async () => {
    await open({ ...held, state: 'authorized_by_payer', can_place_hold: false, can_capture: false, hold_blocked: 'terms_changed' });
    expect(await screen.findByText('You cannot place this hold' + CHANGED)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Place fare hold/ })).toBeNull();
    expect(screen.queryByText(/release the hold|^Hold released/)).toBeNull();
  });

  it.each([
    ['terms_changed', {}, 'You cannot pay this' + CHANGED + ENDS],
    ['expired', {}, 'You cannot pay this. The time for it has passed.' + ENDS],
    ['share_ended', {}, 'You cannot pay this. ' + SHARE + ENDS],
    ['share_ended', { capture_pending: true, can_request_cancel: true }, 'You cannot try this again. ' + SHARE + ASK],
    ['share_unsettled', {}, 'You cannot pay this. ' + GO_ON + ' You can wait for that, or withdraw your permission below to release the hold.'],
    ['share_unsettled', { capture_pending: true, can_request_cancel: true }, 'You cannot try this again. ' + GO_ON + ASK],
    ['released', { can_void: true }, 'You cannot pay this. Test transit has released it. Ask for the release below to end the hold.'],
    ['not_now', {}, 'You cannot pay this' + NOT_NOW + ENDS],
    ['not_now', { hold: undefined }, 'You cannot pay this' + NOT_NOW + ' You can withdraw your permission below.'], // an older server, whose withdrawal releases nothing
    ['unavailable', {}, 'You cannot pay this right now. Payments are being updated. Try again later. Nothing was taken by this.'],
    ['unavailable', { capture_pending: true, can_request_cancel: true }, 'You cannot try this again right now. Payments are being updated. Try again later.' + ASK],
    ['unavailable', { capture_pending: true }, 'You cannot try this again right now. Payments are being updated. Try again later.' + WAIT],
    ['terms_changed', { capture_pending: true, can_request_cancel: true }, 'You cannot try this again' + CHANGED + ASK],
    ['not_now', { capture_pending: true, can_request_cancel: true }, 'You cannot try this again' + NOT_NOW + ASK],
    ['terms_changed', { capture_pending: true, cancel_requested: true, can_request_cancel: false }, 'You cannot try this again' + CHANGED + WAIT],
    ['terms_changed', { can_void: true }, 'You cannot pay this' + CHANGED + ' Test transit has released it. Ask for the release below to end the hold.'],
  ])('%s %j: says why and what ends the hold, and offers no payment that would be refused', async (reason, more, text) => {
    await open(because(reason, more));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: PAY })).toBeNull();
    expect(!!screen.queryByText(/It may still go through\./)).toBe('capture_pending' in more);
    expect(!!screen.queryByRole('button', { name: /^Ask to cancel this payment/ })).toBe('can_request_cancel' in more && more.can_request_cancel === true);
    expect(!!screen.queryByRole('button', { name: /^Request release of fare hold/ })).toBe('can_void' in more);
  });

  const WITHDRAW = ' You can wait, or withdraw your permission below to release the hold.';
  it.each([
    ['share_waiting', "Held, waiting for the others. Nobody is charged before everybody's share of this fare is on hold. If a hold runs out first, nobody is charged and booking it takes new fares."],
    ['earlier_pending', 'Held, waiting for an earlier payment for this activity, yours or somebody else\'s on this trip. Nobody knows yet whether that one goes through. This one can only be paid if that one was not taken, or after it was refunded in full.'],
    ['earlier_taken', 'Held, waiting for a refund. An earlier payment for this activity went through, yours or somebody else\'s on this trip. This one can be paid once that one was refunded in full.'],
  ])('%s: the hold waits, says for what, and is never called paid', async (reason, text) => {
    await open(because(reason, {}));
    expect(await screen.findByText(text + WITHDRAW)).toBeTruthy();
    expect(screen.queryByText(/^You cannot pay|^Collected USD 12|^You paid|^Paid/)).toBeNull();
    expect(screen.queryByRole('button', { name: PAY })).toBeNull();
    expect(screen.getByRole('button', { name: /^Withdraw/ })).toBeTruthy();
  });

  const EARLIER_PENDING = 'There is an earlier payment for this activity, yours or somebody else\'s on this trip, and nobody knows yet whether it goes through. You can still reserve this fare. You are only charged for it if the earlier one was not taken, or after it was refunded in full.';
  const EARLIER_TAKEN = 'An earlier payment for this activity went through, yours or somebody else\'s on this trip. You can still reserve this fare. You are only charged for it once the earlier one was refunded in full.';
  it.each([['pending', EARLIER_PENDING], ['taken', EARLIER_TAKEN]])('an earlier payment (%s) is said before a hold is placed, which stays possible', async (earlier_payment, text) => {
    await open({ ...held, state: 'authorized_by_payer', processorExposure: 0, can_place_hold: true, can_capture: false, earlier_payment });
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Place fare hold/ })).toBeTruthy();
  });

  it.each([['pending', EARLIER_PENDING], ['taken', EARLIER_TAKEN]])('an earlier payment (%s) is said before permission is given, which stays possible', async (earlier_payment, text) => {
    const head = { request, version: uid(31), quote: uid(32), revision: 1, generation: 1 }, until = Math.floor(Date.now() / 1000) + 600;
    call.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ...head, instructions: [], offers: [{ kind: 'activity', line: 0, provider: 'Test transit', amount: 600, currency: 'USD', from_stop: uid(33), to_stop: uid(33),
      depart_from: until, depart_until: until, party: 2, recorded: false, booking: 'b-1', token: 'a'.repeat(64), until, earlier_payment }] }) } as never);
    await render(<TrailFarePayments base="/api/trips/t/plan/whole-trails" head={head}/>);
    await fireEvent.press(await button('Review my fare payments'));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Authorize USD 6.00/ })).toBeTruthy();
  });

  it("a paid share whose others cannot follow says that nothing was refunded and who has it", async () => {
    await open({ ...captured, others_unpaid: true });
    expect(await screen.findByText("You paid your share, but somebody else's share of this fare cannot be paid any more. Your money was not fully refunded. Our support team has this on its list.")).toBeTruthy();
    expect(screen.queryByRole('button', { name: PAY })).toBeNull();
  });

  const PAUSED = "You asked to withdraw. Somebody else's payment for this fare was already started or taken, so your withdrawal is on hold until our support team has settled it. You are not charged meanwhile. Any hold stays in place.";
  it.each([[true], [false]])('a paused withdrawal says so, offers no payment and no second withdrawal, and can be taken back only while the fare stands (%s)', async (can_keep) => {
    const row = because('withdrawal_paused', { withdrawal_paused: true, can_keep });
    await open(row);
    expect(await screen.findByText(PAUSED)).toBeTruthy();
    expect(screen.queryByText(/^You cannot/)).toBeNull();
    for (const name of [PAY, /^Withdraw/, /^Ask to cancel/]) expect(screen.queryByRole('button', { name })).toBeNull();
    const keep = screen.queryByRole('button', { name: /^Keep my payment/ });
    expect(!!keep).toBe(can_keep);
    if (!keep) return;
    call.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ state: 'held' }) } as never)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ instructions: [{ ...held, captured: 0, refunded: 0, can_capture: false }] }) } as never);
    await fireEvent.press(keep);
    await waitFor(() => expect(screen.queryByText(PAUSED)).toBeNull());
    expect(call.mock.calls.map((c) => c[1]).find((o: any) => o?.method === 'POST')).toMatchObject({ body: { action: 'keep', instruction: row.id } });
  });

  it('a payment that was taken has no withdrawal button, also while the processor cannot be read', async () => {
    const { captured: _, refunded: __, ...unread } = captured;
    for (const row of [captured, { ...unread, state: 'reconciling', last_verified: { at: '2026-12-22T10:00:00Z', captured: 1200, refunded: 0 } }]) {
      await open(row);
      expect(await screen.findByText(/Collected USD/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^Withdraw/ })).toBeNull();
      await screen.unmount();
    }
  });

  it.each([['released', ' Test transit has released it.'], ['share_unsettled', ' ' + GO_ON]])('a hold that is not offered because of %s says so', async (hold_blocked, why) => {
    await open({ ...held, state: 'authorized_by_payer', can_place_hold: false, can_capture: false, hold_blocked });
    expect(await screen.findByText('You cannot place this hold.' + why)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Place fare hold/ })).toBeNull();
  });

  it.each([[{ share_ended: true }, SHARE], [{ share_unsettled: true }, UNSETTLED + ' You can give your permission if their payment stands after all.'], [{ terms_changed: true }, 'The terms are not the ones you gave permission for before. Paying for this takes new fares.'], [{}, 'Fare authorization unavailable for these terms.'],
    [{ recorded: true }, 'Your recorded fare decision appears below.']])('%j: a fare that cannot be permitted has no button, and says why', async (more, text) => {
    const head = { request, version: uid(31), quote: uid(32), revision: 1, generation: 1 }, until = Math.floor(Date.now() / 1000) + 600;
    const offer = { kind: 'activity', line: 0, provider: 'Test transit', amount: 600, currency: 'USD', from_stop: uid(33), to_stop: uid(33), depart_from: until, depart_until: until, party: 2, recorded: false, booking: 'b-1', token: null, until, ...more };
    call.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ...head, offers: [offer], instructions: [] }) } as never);
    await render(<TrailFarePayments base="/api/trips/t/plan/whole-trails" head={head}/>);
    await fireEvent.press(await button('Review my fare payments'));
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Authorize/ })).toBeNull();
  });

  it('a hold refused while payments are updated says that nothing was taken', async () => {
    await open({ ...held, state: 'authorized_by_payer', can_place_hold: false, can_capture: false, hold_blocked: 'unavailable' });
    expect(await screen.findByText('You cannot place this hold right now. Payments are being updated. Try again later. Nothing was taken by this.')).toBeTruthy();
  });

  it('says before a withdrawal that it ends a payment which was sent, and only then', async () => {
    const ENDS_IT = 'Withdrawing ends the payment you started for these fares. It cannot be started again for them.', row = { ...held, captured: 0, refunded: 0, can_capture: false };
    const { captured: _, refunded: __, ...unread } = row;
    for (const [sent, shown] of [[row, true], [{ ...unread, state: 'reconciling' }, true], [{ ...row, state: 'pending' }, true], [{ ...unread, state: 'authorized_by_payer' }, false], [{ ...unread, state: 'expired' }, false],
      [{ ...row, withdrawn: true }, false], [{ ...row, capture_pending: true }, false], [{ ...row, state: 'canceled' }, false], [captured, false]] as const) {
      await open(sent);
      await screen.findByText(/^Test transit · Fare/);
      expect([sent.state, !!screen.queryByText(ENDS_IT)]).toEqual([sent.state, shown]);
      await screen.unmount();
    }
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

describe('asking to cancel a payment that was started', () => {
  const started = { ...held, captured: 0, refunded: 0, can_capture: false, capture_pending: true, cancel_requested: false, can_request_cancel: true, hold: 'held' };
  const asked = { ...started, cancel_requested: true, can_request_cancel: false, hold: 'releasing' };
  const ASK = /^Ask to cancel this payment/, PENDING = 'A cancellation was requested. It is not confirmed yet.', RECORDED = 'Your request was recorded. The payment is not confirmed as cancelled.';
  const CONFIRMED = 'The card processor confirmed it: this payment is cancelled.', TOOK = 'This payment went through before it could be cancelled.';
  const request = { action: 'request_cancel', instruction: held.id };
  const ask = async (...then: object[]) => {
    await open(started);
    expect(await screen.findByText('Asking to cancel this payment does not cancel your booking with Test transit.')).toBeTruthy();
    call.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ state: 'canceled' }) } as never).mockResolvedValueOnce(ok(...then) as never);
    await twice(await button(ASK));
  };

  it('two taps send one request, and without an outcome it is called a request and never a cancellation', async () => {
    await ask(asked);
    expect(await screen.findByText(RECORDED)).toBeTruthy(); // the reply said canceled; the payment itself does not
    expect(screen.getByText(PENDING)).toBeTruthy();
    expect(screen.getByText(/It may still go through\./)).toBeTruthy();
    for (const text of [CONFIRMED, 'Payment canceled', 'Permission withdrawn', /refund confirmed/i]) expect(screen.queryByText(text)).toBeNull();
    expect(screen.queryByRole('button', { name: ASK })).toBeNull();
    expect(writes()).toEqual([request]);
  });

  it('is called cancelled once the record says so, with the hold said apart', async () => {
    await ask({ ...asked, state: 'canceled', capture_pending: false, withdrawn: true, hold: 'released', processorExposure: 0 });
    for (const text of [CONFIRMED, 'Payment canceled', 'Permission withdrawn', 'Hold released. Nothing is reserved for this payment.']) expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByText(PENDING)).toBeNull();
  });

  it('says so when the payment went through first', async () => {
    await ask({ ...captured, capture_pending: false, cancel_requested: true, can_request_cancel: false, hold: 'none' });
    expect(await screen.findByText(TOOK)).toBeTruthy();
    for (const text of [CONFIRMED, PENDING, /^Hold released/]) expect(screen.queryByText(text)).toBeNull();
  });

  it('a withdrawn permission and a hold that is still being released are two statements', async () => {
    await open({ ...held, captured: 0, refunded: 0, can_capture: false, withdrawn: true, hold: 'releasing' });
    expect(await screen.findByText('Permission withdrawn')).toBeTruthy();
    expect(screen.getByText('The hold is not confirmed as released yet. Until then the amount may stay reserved.')).toBeTruthy();
    expect(screen.getByText('Funds held')).toBeTruthy();
  });

  it('an answer from a server that does not know any of this still shows the history', async () => {
    await open({ ...held, hold: 'something newer' });
    expect(await screen.findByText('Funds held')).toBeTruthy();
    expect(screen.queryByRole('button', { name: ASK })).toBeNull();
  });
});
