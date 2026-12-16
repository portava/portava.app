/**
 * WP-08 / TEL-F03 — the sender withdraws a pending message request.
 *
 * The button asks first, calls POST /api/message-requests/:id/cancel, and on
 * every outcome other than a plain failure asks the caller to RE-READ the
 * request status — the banner goes away because the server says nothing is
 * pending, not because this button assumed it.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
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

async function confirm() {
  await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
  const buttons = alertSpy.mock.calls[0][2] as Btn[];
  // TESTING.md Rule 2: call the Alert button's onPress directly, not inside act().
  buttons.find((b) => b.text === 'Cancel request')!.onPress!();
}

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
  const buttons = alertSpy.mock.calls[0][2] as Btn[];
  await view.rerender(<CancelRequestButton requestId="req-8" onCancelled={onCancelled} />);
  buttons.find(b => b.text === 'Cancel request')!.onPress!();
  expect(mockCancel).not.toHaveBeenCalled();
});
it('ignores a repeated confirmation and a response arriving after unmount', async () => {
  let resolve!: (r: unknown) => void;
  mockCancel.mockReturnValue(new Promise(r => { resolve = r; }));
  const onCancelled = jest.fn();
  const view = await render(<CancelRequestButton requestId="req-7" onCancelled={onCancelled} />);
  await confirm();
  (alertSpy.mock.calls[0][2] as Btn[]).find(b => b.text === 'Cancel request')!.onPress!();
  await view.unmount();
  resolve({ok:true,data:{status:'cancelled',requestId:'req-7'}});
  await Promise.resolve();
  expect(mockCancel).toHaveBeenCalledTimes(1);
  expect(onCancelled).not.toHaveBeenCalled();
});

it('ignores a confirmation when the signed-in session changed behind the prompt', async () => {
  await render(<CancelRequestButton requestId="req-7" onCancelled={jest.fn()} />);
  await fireEvent.press(screen.getByTestId('telegraph-cancel-request'));
  seedObservedOwnerSession('me-1','new-login');
  (alertSpy.mock.calls[0][2] as Btn[]).find(b => b.text === 'Cancel request')!.onPress!();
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
