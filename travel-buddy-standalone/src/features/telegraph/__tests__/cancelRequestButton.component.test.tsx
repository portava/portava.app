/**
 * WP-08 / TEL-F03 — the sender withdraws a pending message request.
 *
 * The button asks first, calls POST /api/message-requests/:id/cancel, and on
 * every outcome other than a plain failure asks the caller to RE-READ the
 * request status — the banner goes away because the server says nothing is
 * pending, not because this button assumed it.
 *
 * Evidence level: BUTTON CALLBACKS. The parent is stubbed here — `onCancelled`
 * and `onRecheck` are spies, so these cases prove what the control asks its
 * caller to do, never what a screen renders. The real banner in the real
 * conversation screen is covered by cancelRequestBanner.component.test.tsx.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import {
  seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession,
} from '../../../services/__tests__/observedOwnerSessionFixture.ts';
// NOTE: auth listener transport only. The production owner observer and account fences stay real.
jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => {
    listeners.add(listener);
    return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
  } } } };
});
beforeEach(() => { setDiscoveryViewerFromSession('me-1'); seedObservedOwnerSession('me-1','session-1'); });
afterEach(() => { disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

const mockCancel = jest.fn();
// NOTE: intentionally exhaustive — the real module builds a Supabase client at
// import time; the button calls cancelMessageRequest only.
jest.mock('../../../services/messaging.ts', () => ({
  cancelMessageRequest: (...a: unknown[]) => mockCancel(...a),
}));

import { CancelRequestButton } from '../requests/CancelRequestButton.tsx';

type Btn = { text?: string; onPress?: () => void };
let alertSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { alertSpy.mockRestore(); });

/**
 * Presses a button of the `index`-th "Cancel request?" prompt.
 *
 * The "Cancel request" handler updates state synchronously (`setBusy(true)`)
 * and again after the server answers. Called bare, as TESTING.md rule 2 says,
 * that first update lands outside act() — the seven "An update to
 * CancelRequestButton inside a test was not wrapped in act(...)" warnings this
 * suite printed (one per confirming case, all at `setBusy(true)`). The press is
 * therefore AWAITED inside RNTL's act(): act() returns only after React has
 * committed the update and drained every microtask the handler queued, so no
 * act scope is left floating (the hazard rule 2 was written against).
 */
async function pressPrompt(text: 'Cancel request' | 'Keep waiting', index = 0) {
  const call = alertSpy.mock.calls[index];
  expect(call?.[0]).toBe('Cancel request?');
  const button = (call[2] as Btn[]).find((b) => b.text === text)!;
  await act(async () => { button.onPress!(); });
}

async function confirm() {
  await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
  await pressPrompt('Cancel request');
}

/** A server answer the test releases when it chooses. */
function hold() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** Releases a held answer and waits until the control has finished handling it. */
async function release(held: ReturnType<typeof hold>, value: unknown) {
  await act(async () => { held.resolve(value); });
}

const titles = () => alertSpy.mock.calls.map((c) => c[0]);
const cancelled = (requestId = 'req-7') => ({ ok: true, data: { status: 'cancelled', requestId } });

it('asks first; cancelling nothing until confirmed', async () => {
  await render(<CancelRequestButton requestId="req-7" onCancelled={jest.fn()} />);
  await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
  expect(mockCancel).not.toHaveBeenCalled();
});

it('a cancelled request asks the caller to re-read', async () => {
  const onCancelled = jest.fn();
  mockCancel.mockResolvedValueOnce({ ok: true, data: { status: 'cancelled', requestId: 'req-7' } });
  await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} />);
  await confirm();
  await waitFor(() => expect(onCancelled).toHaveBeenCalledTimes(1));
  expect(mockCancel).toHaveBeenCalledWith('req-7');
  await waitFor(() => expect(screen.getByText('Cancel')).toBeTruthy());
});

it('a closed request is reported without guessing who closed it, and the caller re-reads', async () => {
  const onCancelled = jest.fn();
  mockCancel.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'invalid_payload', message: 'Request is no longer pending' });
  await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} />);
  await confirm();
  await waitFor(() => expect(onCancelled).toHaveBeenCalledTimes(1));
  expect(alertSpy.mock.calls.some((c) => c[0] === 'Request closed')).toBe(true);
  await waitFor(() => expect(screen.getByText('Cancel')).toBeTruthy());
});

it('a network failure does not claim that a cancellation succeeded or failed', async () => {
  const onCancelled = jest.fn();
  mockCancel.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' });
  await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} />);
  await confirm();
  await waitFor(() => expect(alertSpy.mock.calls.some((c) => c[0] === 'Cancellation not confirmed')).toBe(true));
  expect(onCancelled).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByText('Cancel')).toBeTruthy());
});

it('retires the confirmation when a different request takes its place', async () => {
  mockCancel.mockResolvedValue({ ok:true, data:{ status:'cancelled', requestId:'req-7' } });
  const onCancelled = jest.fn();
  const view = await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} />);
  await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
  await view.rerender(<CancelRequestButton requestId="req-8" onCancelled={onCancelled} />);
  await pressPrompt('Cancel request');
  expect(mockCancel).not.toHaveBeenCalled();
});
// The rule changed (owner, 2026-12-27): the banner goes when their acceptance is read first, and dropping the answer then
// looked like a cancellation that worked. What the server refused is said; there is no banner left to read again for.
it.each([
  ['a cancellation needs no word', { ok: true, data: { status: 'cancelled', requestId: 'req-7' } }, []],
  ['an acceptance is said', { ok: false, data: null, errorKind: 'invalid_payload', message: 'Request is already accepted', reason: 'already_accepted' }, ['Already accepted']],
  ['a lost answer is said', { ok: false, data: null, errorKind: 'network_unreachable' }, ['Cancellation not confirmed']],
])('ignores a repeated confirmation, and when the banner has gone before the answer: %s', async (_what, answer, said) => {
  const reply = hold();
  mockCancel.mockReturnValue(reply.promise);
  const onCancelled = jest.fn(), onRecheck = jest.fn();
  const view = await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} onRecheck={onRecheck} />);
  await confirm();
  await pressPrompt('Cancel request');
  await view.unmount();
  // Released inside act() so the control's continuation has really run before
  // the assertions (one `await Promise.resolve()` did not get that far).
  await release(reply, answer);
  expect(mockCancel).toHaveBeenCalledTimes(1);
  expect(onCancelled).not.toHaveBeenCalled();
  expect(onRecheck).not.toHaveBeenCalled();
  expect(titles()).toEqual(['Cancel request?', ...said]);
});

it('says nothing when the whole page has gone, or somebody else has signed in, before the answer', async () => {
  for (const leave of ['page', 'account']) {
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    let current = true;
    const view = await render(<CancelRequestButton requestId="req-7" onCancelled={jest.fn()} isCurrent={() => current} />);
    alertSpy.mockClear();
    await confirm();
    await view.unmount();
    if (leave === 'page') current = false; else seedObservedOwnerSession('me-1', 'new-login');
    await release(reply, { ok: false, data: null, errorKind: 'invalid_payload', message: 'Request is already accepted', reason: 'already_accepted' });
    expect(titles()).toEqual(['Cancel request?']);
  }
});

it('ignores a confirmation when the signed-in session changed behind the prompt', async () => {
  await render(<CancelRequestButton requestId="req-7" onCancelled={jest.fn()} />);
  await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
  seedObservedOwnerSession('me-1','new-login');
  await pressPrompt('Cancel request');
  expect(mockCancel).not.toHaveBeenCalled();
});
it.each([{ok:true,data:{status:'cancelled',requestId:'other'}},{ok:false,errorKind:'invalid_payload',message:'Bad id'}])(
  'rechecks an uncertain outcome without claiming a response %#', async result => {
    const cancelled=jest.fn(), recheck=jest.fn();
    mockCancel.mockResolvedValueOnce(result);
    await render(<CancelRequestButton requestId="req-7" onCancelled={cancelled} onRecheck={recheck} />);
    await confirm();
    await waitFor(() => expect(recheck).toHaveBeenCalledTimes(1));
    expect(cancelled).not.toHaveBeenCalled();
    expect(alertSpy.mock.calls.some(c => c[0] === 'Already answered')).toBe(false);
  });
it('reports a confirmed recipient answer and reloads', async () => {
  const reload=jest.fn();
  mockCancel.mockResolvedValueOnce({ok:false,errorKind:'invalid_payload',message:'Request is already accepted'});
  await render(<CancelRequestButton requestId="req-7" onCancelled={reload} />);
  await confirm();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(alertSpy.mock.calls.some(c => c[0] === 'Already answered')).toBe(true);
});

it('names an acceptance only when the server says that it is one for good', async () => {
  const reload = jest.fn();
  mockCancel.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'invalid_payload', message: 'Request is already accepted', reason: 'already_accepted' });
  await render(<CancelRequestButton requestId="req-7" onCancelled={reload} />);
  await confirm();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(titles()).toEqual(['Cancel request?', 'Already accepted']);
});

describe('held answers, duplicates and stale outcomes (button callbacks; parent stubbed)', () => {
  it('shows pending feedback and offers no second prompt while the answer is held', async () => {
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    const onCancelled = jest.fn();
    await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} />);
    await confirm();
    const control = screen.getByTestId('telegraph-cancel-request');
    expect(control).toBeDisabled();
    expect(screen.queryByText('Cancel')).toBeNull();
    await fireEvent.press(control);
    expect(titles()).toEqual(['Cancel request?']);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(onCancelled).not.toHaveBeenCalled();
    await release(reply, cancelled());
    expect(onCancelled).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('telegraph-cancel-request')).not.toBeDisabled();
    expect(titles()).toEqual(['Cancel request?']);
  });

  it('sends one cancellation when a prompt is confirmed twice or a superseded prompt is confirmed', async () => {
    const reply = hold();
    mockCancel.mockReturnValue(reply.promise);
    const onCancelled = jest.fn();
    await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} />);
    await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
    await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
    expect(titles()).toEqual(['Cancel request?', 'Cancel request?']);
    await pressPrompt('Cancel request', 1);
    await pressPrompt('Cancel request', 0);
    await pressPrompt('Cancel request', 1);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    await release(reply, cancelled());
    await pressPrompt('Cancel request', 1);
    await pressPrompt('Cancel request', 0);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(onCancelled).toHaveBeenCalledTimes(1);
  });

  it('"Keep waiting" retires its prompt', async () => {
    await render(<CancelRequestButton requestId="req-7" onCancelled={jest.fn()} />);
    await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
    await pressPrompt('Keep waiting');
    await pressPrompt('Cancel request');
    expect(mockCancel).not.toHaveBeenCalled();
    expect(screen.getByTestId('telegraph-cancel-request')).not.toBeDisabled();
  });

  it('drops a held answer once a different request takes its place, without touching the new one', async () => {
    const first = hold(), second = hold();
    mockCancel.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const onCancelled = jest.fn(), onRecheck = jest.fn();
    const view = await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} onRecheck={onRecheck} />);
    await confirm();
    await view.rerender(<CancelRequestButton requestId="req-8" onCancelled={onCancelled} onRecheck={onRecheck} />);
    expect(screen.getByText('Cancel')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
    await pressPrompt('Cancel request', 1);
    expect(mockCancel.mock.calls).toEqual([['req-7'], ['req-8']]);
    await release(first, cancelled('req-7'));
    expect(onCancelled).not.toHaveBeenCalled();
    expect(onRecheck).not.toHaveBeenCalled();
    expect(screen.getByTestId('telegraph-cancel-request')).toBeDisabled();
    await release(second, cancelled('req-8'));
    expect(onCancelled).toHaveBeenCalledTimes(1);
    expect(titles()).toEqual(['Cancel request?', 'Cancel request?']);
  });

  it.each([
    ['cancelled', cancelled()],
    ['already accepted', { ok: false, data: null, errorKind: 'invalid_payload', message: 'Request is already accepted' }],
    ['lost reply', { ok: false, data: null, errorKind: 'network_unreachable' }],
  ])('drops a held %s answer after the same account signs out and back in', async (_label, answer) => {
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    const onCancelled = jest.fn(), onRecheck = jest.fn();
    await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} onRecheck={onRecheck} />);
    await confirm();
    await act(async () => {
      emitObservedAuthEvent('SIGNED_OUT', null);
      setDiscoveryViewerFromSession(null);
    });
    await act(async () => {
      setDiscoveryViewerFromSession('me-1');
      emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('me-1', 'session-2'));
    });
    await release(reply, answer);
    expect(onCancelled).not.toHaveBeenCalled();
    expect(onRecheck).not.toHaveBeenCalled();
    expect(titles()).toEqual(['Cancel request?']);
    // The control is usable again, and a fresh intent in the new session is one fresh mutation.
    mockCancel.mockResolvedValueOnce(cancelled());
    await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
    await pressPrompt('Cancel request', 1);
    expect(mockCancel).toHaveBeenCalledTimes(2);
    expect(onCancelled).toHaveBeenCalledTimes(1);
  });

  it('drops a held answer once the parent says its request page is no longer current', async () => {
    const reply = hold();
    mockCancel.mockReturnValueOnce(reply.promise);
    let current = true;
    const onCancelled = jest.fn(), onRecheck = jest.fn();
    await render(<CancelRequestButton requestId="req-7" isCurrent={() => current}
      onCancelled={onCancelled} onRecheck={onRecheck} />);
    await confirm();
    current = false;
    await release(reply, { ok: false, data: null, errorKind: 'invalid_payload', message: 'Request is already declined' });
    expect(onCancelled).not.toHaveBeenCalled();
    expect(onRecheck).not.toHaveBeenCalled();
    expect(titles()).toEqual(['Cancel request?']);
  });

  it.each([
    ['rejected', () => mockCancel.mockRejectedValueOnce(new TypeError('Network request failed'))],
    ['unreachable', () => mockCancel.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' })],
    ['timed out', () => mockCancel.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'timeout' })],
  ])('a committed cancellation whose reply is lost (%s) asks for a recheck and claims nothing', async (_label, arrange) => {
    arrange();
    const onCancelled = jest.fn(), onRecheck = jest.fn();
    await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} onRecheck={onRecheck} />);
    await confirm();
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(onRecheck).toHaveBeenCalledTimes(1);
    expect(onCancelled).not.toHaveBeenCalled();
    expect(titles()).toEqual(['Cancel request?', 'Cancellation not confirmed']);
  });

  it.each([
    ['cancelled', cancelled(), 'onCancelled', ['Cancel request?']],
    ['closed', { ok: false, data: null, errorKind: 'invalid_payload', message: 'Request is no longer pending' }, 'onCancelled', ['Cancel request?', 'Request closed']],
    ['lost', { ok: false, data: null, errorKind: 'network_unreachable' }, 'onRecheck', ['Cancel request?', 'Cancellation not confirmed']],
  ])('stays pending until the caller has re-read a %s outcome', async (_label, answer, callback, alerts) => {
    const reread = hold();
    const onCancelled = jest.fn(() => reread.promise), onRecheck = jest.fn(() => reread.promise);
    mockCancel.mockResolvedValueOnce(answer);
    await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} onRecheck={onRecheck} />);
    await confirm();
    expect((callback === 'onCancelled' ? onCancelled : onRecheck)).toHaveBeenCalledTimes(1);
    const control = screen.getByTestId('telegraph-cancel-request');
    expect(control).toBeDisabled();
    expect(screen.queryByText('Cancel')).toBeNull();
    await fireEvent.press(control);
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect(titles()).toEqual(alerts);
    await release(reread, undefined);
    expect(screen.getByTestId('telegraph-cancel-request')).not.toBeDisabled();
    expect(screen.getByText('Cancel')).toBeTruthy();
  });

  it('a failed reread still releases the control, and a reread outliving its request changes nothing', async () => {
    const failed = hold(), outlived = hold();
    // The screen's reread never rejects (it publishes its own error), so the
    // test owns this rejection; the control must still not leak one of its own.
    failed.promise.catch(() => {});
    const onCancelled = jest.fn().mockReturnValueOnce(failed.promise).mockReturnValueOnce(outlived.promise);
    mockCancel.mockResolvedValue(cancelled());
    const view = await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} />);
    await confirm();
    await act(async () => { failed.reject(new Error('reread failed')); });
    expect(screen.getByTestId('telegraph-cancel-request')).not.toBeDisabled();
    await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
    await pressPrompt('Cancel request', 1);
    expect(onCancelled).toHaveBeenCalledTimes(2);
    await view.rerender(<CancelRequestButton requestId="req-8" onCancelled={onCancelled} />);
    await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
    const third = hold();
    mockCancel.mockReturnValueOnce(third.promise);
    await pressPrompt('Cancel request', 2);
    await release(outlived, undefined);
    expect(screen.getByTestId('telegraph-cancel-request')).toBeDisabled();
    await release(third, cancelled('req-8'));
    expect(onCancelled).toHaveBeenCalledTimes(3);
    expect(mockCancel.mock.calls).toEqual([['req-7'], ['req-7'], ['req-8']]);
  });
});
