/**
 * TRIP-F23: TripLifecycleCard — confirmed lifecycle actions, sent once per
 * confirmation with its own key, reported as the server answered.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { TripLifecycleCard } from '../TripLifecycleCard.tsx';

const lifecycle = { state: 'ok' as const, data: { tripId: 't1', lifecycle: 'PLANNING', reason: null, unread: [], storedStatus: 'planning' } };

it('the owner sees the arrows from the stored status, minus what the screen already offers', async () => {
  const load = jest.fn().mockResolvedValue(lifecycle);
  await render(<TripLifecycleCard tripId="t1" isOwner storedStatus="upcoming" exclude={['complete']} load={load} />);
  await waitFor(() => screen.getByTestId('trip-lifecycle-state'));
  expect(screen.getByTestId('trip-lifecycle-cancel')).toBeTruthy();
  expect(screen.getByTestId('trip-lifecycle-archive')).toBeTruthy();
  expect(screen.getByTestId('trip-lifecycle-delete')).toBeTruthy();
  expect(screen.queryByTestId('trip-lifecycle-complete')).toBeNull();
});

it('nothing is sent until the owner confirms; a confirmed action is sent with a key and reported done', async () => {
  const load = jest.fn().mockResolvedValue(lifecycle);
  const act = jest.fn().mockResolvedValue({ state: 'done', data: { status: 'cancelled' }, status: 200 });
  const confirm = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const onChanged = jest.fn();
  await render(<TripLifecycleCard tripId="t1" isOwner storedStatus="upcoming" load={load} act={act} confirm={confirm} onChanged={onChanged} />);
  await waitFor(() => screen.getByTestId('trip-lifecycle-cancel'));
  await fireEvent.press(screen.getByTestId('trip-lifecycle-cancel'));
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(act).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('trip-lifecycle-cancel'));
  await waitFor(() => screen.getByTestId('trip-lifecycle-done-cancel'));
  expect(act).toHaveBeenCalledWith('t1', 'cancel', expect.stringMatching(/^trip-cancel:t1:/));
  expect(onChanged).toHaveBeenCalledWith('cancel');
});

it('an action the server did not answer is retried with THE SAME key, without asking again', async () => {
  const load = jest.fn().mockResolvedValue(lifecycle);
  const act = jest.fn().mockResolvedValueOnce({ state: 'unavailable', detail: 'network error' }).mockResolvedValue({ state: 'done', data: null, status: 204 });
  const confirm = jest.fn().mockResolvedValue(true);
  await render(<TripLifecycleCard tripId="t1" isOwner storedStatus="planning" load={load} act={act} confirm={confirm} />);
  await waitFor(() => screen.getByTestId('trip-lifecycle-delete'));
  await fireEvent.press(screen.getByTestId('trip-lifecycle-delete'));
  await waitFor(() => screen.getByTestId('trip-lifecycle-unreached-delete'));
  await fireEvent.press(screen.getByTestId('trip-lifecycle-action-retry'));
  await waitFor(() => screen.getByTestId('trip-lifecycle-done-delete'));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(act.mock.calls[0][2]).toBe(act.mock.calls[1][2]);
});

it('the kernel\'s refusal is shown by name', async () => {
  const load = jest.fn().mockResolvedValue(lifecycle);
  const act = jest.fn().mockResolvedValue({ state: 'refused', status: 409, reason: 'TRIP_LIFECYCLE_INVALID_TRANSITION', detail: 'A completed trip cannot become cancelled' });
  await render(<TripLifecycleCard tripId="t1" isOwner storedStatus="active" load={load} act={act} confirm={jest.fn().mockResolvedValue(true)} />);
  await waitFor(() => screen.getByTestId('trip-lifecycle-cancel'));
  await fireEvent.press(screen.getByTestId('trip-lifecycle-cancel'));
  await waitFor(() => screen.getByTestId('trip-lifecycle-refused-cancel'));
});

it('an archived trip offers nothing; a crew member whose read failed sees nothing', async () => {
  const load = jest.fn().mockResolvedValue(lifecycle);
  await render(<TripLifecycleCard tripId="t1" isOwner storedStatus="archived" load={load} />);
  await waitFor(() => screen.getByTestId('trip-lifecycle-state'));
  expect(screen.queryByTestId('trip-lifecycle-archive')).toBeNull();
  const failed = jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'HTTP 500' });
  const r = await render(<TripLifecycleCard tripId="t2" isOwner={false} storedStatus="planning" load={failed} />);
  await waitFor(() => expect(failed).toHaveBeenCalled());
  expect(r.queryByTestId('trip-lifecycle-card')).toBeNull();
});

it('the owner is told when the lifecycle could not be read, with a retry', async () => {
  const load = jest.fn().mockResolvedValueOnce({ state: 'unavailable', detail: 'HTTP 500' }).mockResolvedValue(lifecycle);
  await render(<TripLifecycleCard tripId="t1" isOwner storedStatus="planning" load={load} />);
  await waitFor(() => screen.getByTestId('trip-lifecycle-unavailable'));
  await fireEvent.press(screen.getByTestId('trip-lifecycle-retry'));
  await waitFor(() => screen.getByTestId('trip-lifecycle-state'));
});

it.each([
  ['cancel', 'pending', 'Trail payment still pending', 'Your Trail payment is still pending and may still go through. It was not cancelled or refunded.'],
  ['archive', 'unknown', 'Trail payments not checked', 'We could not check your Trail payments. One that was already started may still go through. This did not cancel or refund any payment.'],
  ['delete', 'pending', 'Trail payment still pending', 'Your Trail payment is still pending and may still go through. It was not cancelled or refunded.'],
] as const)('%s goes ahead while a Trail payment is %s, and that is said apart, before the screen may close', async (action, payment, title, text) => {
  const order: string[] = [], notify = jest.fn(() => { order.push('told'); }), onChanged = jest.fn(() => { order.push('changed'); });
  await render(<TripLifecycleCard tripId="t1" isOwner storedStatus="upcoming" load={jest.fn().mockResolvedValue(lifecycle)} confirm={jest.fn().mockResolvedValue(true)}
    act={jest.fn().mockResolvedValue({ state: 'done', data: null, status: 200, payment })} notify={notify} onChanged={onChanged} />);
  await fireEvent.press(await screen.findByTestId(`trip-lifecycle-${action}`));
  await waitFor(() => screen.getByTestId(`trip-lifecycle-done-${action}`));
  expect(notify.mock.calls).toEqual([[title, text]]);
  expect(order).toEqual(['told', 'changed']);
  expect(screen.getByTestId('trip-lifecycle-payment')).toHaveTextContent(text);
});

it('says nothing about payments when the server said nothing', async () => {
  const notify = jest.fn();
  await render(<TripLifecycleCard tripId="t1" isOwner storedStatus="upcoming" load={jest.fn().mockResolvedValue(lifecycle)} confirm={jest.fn().mockResolvedValue(true)}
    act={jest.fn().mockResolvedValue({ state: 'done', data: null, status: 200 })} notify={notify} />);
  await fireEvent.press(await screen.findByTestId('trip-lifecycle-cancel'));
  await waitFor(() => screen.getByTestId('trip-lifecycle-done-cancel'));
  expect(notify).not.toHaveBeenCalled();
  expect(screen.queryByTestId('trip-lifecycle-payment')).toBeNull();
});

describe('leaving a trip (D18-2)', () => {
  const show = (over: object = {}) => {
    const p = { load: jest.fn().mockResolvedValue(lifecycle), act: jest.fn().mockResolvedValue({ state: 'done', data: { status: 'left' }, status: 200 }), confirm: jest.fn().mockResolvedValue(true), onChanged: jest.fn(), ...over };
    return { ...p, ui: render(<TripLifecycleCard tripId="t1" isOwner={false} canLeave storedStatus="upcoming" {...p} />) };
  };

  it('says what it does and does not do, asks first, and does not read the trip again afterwards', async () => {
    const p = show(); await p.ui;
    const button = await screen.findByRole('button', { name: 'Leave trip' });
    await fireEvent.press(button);
    await waitFor(() => expect(p.onChanged).toHaveBeenCalledWith('leave'));
    const [title, body, destructive] = p.confirm.mock.calls[0];
    expect([title, destructive]).toEqual(['Leave this trip?', true]);
    expect(body).toMatch(/no longer see this trip's plan or chat/);
    expect(body).toMatch(/not cancelled or refunded/);
    expect(p.act).toHaveBeenCalledWith('t1', 'leave', expect.stringMatching(/^trip-leave:t1:/));
    expect(p.load).toHaveBeenCalledTimes(1);
  });

  it('nothing is sent when the person changes their mind', async () => {
    const p = show({ confirm: jest.fn().mockResolvedValue(false) }); await p.ui;
    await fireEvent.press(await screen.findByTestId('trip-lifecycle-leave'));
    await waitFor(() => expect(p.confirm).toHaveBeenCalled());
    expect(p.act).not.toHaveBeenCalled();
  });

  it('a refusal is shown in the server\'s words, and the screen stays', async () => {
    const p = show({ act: jest.fn().mockResolvedValue({ state: 'refused', status: 409, reason: 'trip_ended', detail: 'This trip has ended, so it stays in your past trips.' }) }); await p.ui;
    await fireEvent.press(await screen.findByTestId('trip-lifecycle-leave'));
    expect(await screen.findByTestId('trip-lifecycle-refused-leave')).toHaveTextContent(/This trip has ended, so it stays in your past trips\./);
    expect(p.onChanged).not.toHaveBeenCalled();
  });

  it('is offered even when the lifecycle could not be read, and not without the server\'s word', async () => {
    const failed = { load: jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'HTTP 500' }) };
    const p = show(failed); await p.ui;
    expect(await screen.findByTestId('trip-lifecycle-leave')).toBeTruthy();
    const q = show({ canLeave: false }); await q.ui;
    await waitFor(() => expect(q.load).toHaveBeenCalled());
    expect(screen.queryByTestId('trip-lifecycle-leave')).toBeNull();
  });
});

it('every action that ends the trip says that location sharing with the crew stops', () => {
  const { ACTION_COPY } = jest.requireActual('../tripLifecycle.ts');
  for (const [name, copy] of Object.entries<{ confirmBody?: string }>(ACTION_COPY)) {
    const says = /Anyone still sharing their location with the crew stops sharing\./.test(JSON.stringify(copy));
    expect([name, says]).toEqual([name, ['cancel', 'complete', 'archive', 'delete'].includes(name)]);
  }
});
