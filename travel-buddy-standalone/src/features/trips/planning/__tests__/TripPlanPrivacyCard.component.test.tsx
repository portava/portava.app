/**
 * census-trips TR116: TripPlanPrivacyCard — the app reads a plan's §6.3 scope
 * and sets it, and says "Saved" only on the server's answer.
 *
 * RNTL v14: always await render() and fireEvent.
 */
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';

import { TripPlanPrivacyCard } from '../TripPlanPrivacyCard.tsx';
import { TripPlanAttendanceCard } from '../../plans/TripPlanAttendanceCard.tsx';
import { PRIVACY_SCOPE_LABEL } from '../tripPlanPrivacy.ts';
import { shareCardRead } from '../shareCardRead.ts';
import { TripPlanReadError } from '../../shared/tripApi.ts';
import type { TripPlanResult } from '../tripPlan.ts';

const own = { state: 'ok' as const, data: [
  { id: 'p1', title: 'Dinner at Ramiro', scope: 'crew' as const },
  { id: 'p2', title: 'Spa', scope: null },
] };

it('reads the viewer\'s own plans with who can see each; an unread scope is "not known", never a default', async () => {
  const load = jest.fn().mockResolvedValue(own);
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} />);
  await waitFor(() => screen.getByTestId('plan-privacy-p1'));
  expect(load).toHaveBeenCalledWith('t1', 'me');
  expect(screen.getByTestId('plan-privacy-scope-p1').props.children).toEqual(['Seen by: ', 'Trip crew']);
  expect(screen.getByTestId('plan-privacy-scope-p2').props.children).toEqual(['Seen by: ', 'not known']);
  expect(screen.getByTestId('plan-privacy-set-p1-crew').props.accessibilityState).toEqual({ selected: true, disabled: false });
  expect(screen.getByLabelText('Dinner at Ramiro: Only me')).toBeTruthy();
  expect(screen.queryByTestId('plan-privacy-set-p1-selected_participants')).toBeNull();
});

it('setting a scope sends it for that plan and draws the scope the SERVER answered', async () => {
  const setScope = jest.fn().mockResolvedValue({ state: 'saved', scope: 'private' });
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={jest.fn().mockResolvedValue(own)} setScope={setScope} />);
  await waitFor(() => screen.getByTestId('plan-privacy-p1'));
  await fireEvent.press(screen.getByTestId('plan-privacy-set-p1-private'));
  await waitFor(() => screen.getByTestId('plan-privacy-saved-p1'));
  expect(setScope).toHaveBeenCalledWith('t1', 'p1', 'private');
  expect(screen.getByTestId('plan-privacy-scope-p1').props.children).toEqual(['Seen by: ', 'Only me']);
  expect(screen.getByTestId('plan-privacy-set-p1-private').props.accessibilityState).toEqual({ selected: true, disabled: false });
});

it('a refusal is shown with the server\'s message, and the scope drawn does not move', async () => {
  const setScope = jest.fn().mockResolvedValue({ state: 'refused', status: 403, reason: 'TRIP_PLAN_SCOPE_WIDENING_REFUSED', detail: 'Only the person who added this plan can make it visible to more people.' });
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={jest.fn().mockResolvedValue(own)} setScope={setScope} />);
  await waitFor(() => screen.getByTestId('plan-privacy-p1'));
  await fireEvent.press(screen.getByTestId('plan-privacy-set-p1-public'));
  await waitFor(() => screen.getByTestId('plan-privacy-refused-p1'));
  expect(screen.getByText(/Not changed — Only the person who added this plan can make it visible to more people\./)).toBeTruthy();
  expect(screen.queryByTestId('plan-privacy-saved-p1')).toBeNull();
  expect(screen.getByTestId('plan-privacy-scope-p1').props.children).toEqual(['Seen by: ', 'Trip crew']);
});

it('reads back a possibly saved scope without retrying the write or showing a stale audience', async () => {
  let finish!: () => void;
  const load = jest.fn().mockResolvedValueOnce(own).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ state: 'ok', data: [{ ...own.data[0], scope: 'public' }] });
  }));
  const setScope = jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'lost response' });
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope} />);
  await fireEvent.press(await screen.findByTestId('plan-privacy-set-p1-public'));
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/Nothing changed/)).toBeNull();
  expect(screen.queryByText(/Seen by: Trip crew/)).toBeNull();
  expect(screen.getByText(/could not confirm/i)).toBeTruthy();
  await act(async () => finish());
  expect(screen.getByTestId('plan-privacy-set-p1-public').props.accessibilityState.selected).toBe(true);
  expect(screen.queryByTestId('plan-privacy-saved-p1')).toBeNull();
  expect(setScope).toHaveBeenCalledTimes(1);
});

it('never shows "Saved" beside the audience of a read that left before the save', async () => {
  const scoped = (p1: string, p2: string) => ({ state: 'ok' as const, data: [{ id: 'p1', title: 'Dinner', scope: p1 }, { id: 'p2', title: 'Spa', scope: p2 }] });
  let finishRead!: (value: unknown) => void;
  let finishSave!: (value: unknown) => void;
  const load = jest.fn().mockResolvedValueOnce(scoped('private', 'private'))
    .mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }))
    .mockResolvedValue(scoped('private', 'public'));
  const setScope = jest.fn((_trip: string, item: string) => (item === 'p2'
    ? new Promise(resolve => { finishSave = resolve; })
    : Promise.resolve({ state: 'unavailable', detail: 'lost response' })));
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope as never} />);
  await fireEvent.press(await screen.findByTestId('plan-privacy-set-p2-public'));
  await fireEvent.press(screen.getByTestId('plan-privacy-set-p1-private'));
  await act(async () => finishSave({ state: 'saved', scope: 'public' }));
  await act(async () => finishRead(scoped('private', 'private')));
  expect(load).toHaveBeenCalledTimes(3);
  expect(screen.getByTestId('plan-privacy-saved-p2')).toBeTruthy();
  expect(screen.getByTestId('plan-privacy-scope-p2').props.children).toEqual(['Seen by: ', PRIVACY_SCOPE_LABEL.public]);
});

it.each(['public', 'crew'])('does not call an audience current while an unconfirmed change may still arrive (then %s)', async later => {
  jest.useFakeTimers();
  try {
    const load = jest.fn().mockResolvedValueOnce(own).mockResolvedValueOnce(own)
      .mockResolvedValue({ state: 'ok', data: [{ ...own.data[0], scope: later }] });
    const setScope = jest.fn().mockResolvedValue({ state: 'unavailable', detail: 'lost response' });
    await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope} />);
    await fireEvent.press(await screen.findByTestId('plan-privacy-set-p1-public'));
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/current settings/)).toBeNull();
    expect(screen.getByText(/may still take effect/)).toBeTruthy();
    expect(screen.getByTestId('plan-privacy-scope-p1').props.children).toEqual(['Seen by: ', 'not known']);
    expect(screen.getByTestId('plan-privacy-set-p1-crew').props.accessibilityState.selected).toBe(false);
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    expect(load).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/current settings/)).toBeTruthy();
    expect(screen.getByTestId('plan-privacy-scope-p1').props.children).toEqual(['Seen by: ', PRIVACY_SCOPE_LABEL[later as 'public' | 'crew']]);
    await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
    expect(load).toHaveBeenCalledTimes(3);
    expect(setScope).toHaveBeenCalledTimes(1);
  } finally { jest.useRealTimers(); }
});

it('retries only the read after both the write reply and the immediate check fail', async () => {
  const load = jest.fn().mockResolvedValueOnce(own).mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' }).mockResolvedValueOnce(own);
  const setScope = jest.fn().mockRejectedValue(new Error('lost reply'));
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope} />);
  await fireEvent.press(await screen.findByTestId('plan-privacy-set-p1-public'));
  await fireEvent.press(await screen.findByTestId('plan-privacy-reread'));
  expect((await screen.findByTestId('plan-privacy-set-p1-crew')).props.accessibilityState.selected).toBe(true);
  expect(load).toHaveBeenCalledTimes(3);
  expect(setScope).toHaveBeenCalledTimes(1);
});

it('does not launch a read for a previous viewer after a late write failure', async () => {
  let finish!: () => void;
  const load = jest.fn().mockResolvedValue(own);
  const setScope = jest.fn().mockImplementation(() => new Promise(resolve => {
    finish = () => resolve({ state: 'unavailable', detail: 'offline' });
  }));
  const view = await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} setScope={setScope} />);
  await fireEvent.press(await screen.findByTestId('plan-privacy-set-p1-public'));
  await view.rerender(<TripPlanPrivacyCard tripId="t1" currentUserId="other" load={load} setScope={setScope} />);
  await act(async () => finish());
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/could not confirm/i)).toBeNull();
});

it('a plan read that failed is said, not drawn as no plans; Try again re-reads; an empty read says so', async () => {
  const load = jest.fn()
    .mockResolvedValueOnce({ state: 'unavailable', detail: 'HTTP 500' })
    .mockResolvedValueOnce({ state: 'ok', data: [] });
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} />);
  await waitFor(() => screen.getByTestId('plan-privacy-read-failed'));
  expect(screen.getByText(/Couldn.t read this trip.s plan — HTTP 500/)).toBeTruthy();
  expect(screen.queryByTestId('plan-privacy-empty')).toBeNull();
  await fireEvent.press(screen.getByTestId('plan-privacy-reread'));
  await waitFor(() => screen.getByTestId('plan-privacy-empty'));
});

const planAnswer = { canEdit: true, items: [
  { id: 'p1', creatorId: 'me', title: 'Dinner at Ramiro', privacyScope: 'crew', status: 'planned' },
  { id: 'p2', creatorId: 'someone', title: 'Their hike', privacyScope: 'crew', status: 'planned' },
] } as unknown as TripPlanResult;

it('takes the plan read its neighbour already started, and lists only the viewer\'s own plans', async () => {
  const fetchPlan = jest.fn().mockResolvedValue(planAnswer);
  const shared = shareCardRead<TripPlanResult>(fetchPlan);
  await render(<>
    <TripPlanPrivacyCard tripId="t1" currentUserId="me" loadPlans={shared} />
    <TripPlanAttendanceCard tripId="t1" currentUserId="me" loadPlans={shared} loadStructure={jest.fn().mockResolvedValue({ state: 'off' })} />
  </>);
  await waitFor(() => screen.getByTestId('plan-privacy-p1'));
  expect(screen.queryByTestId('plan-privacy-p2')).toBeNull();
  expect(fetchPlan).toHaveBeenCalledTimes(1);
});

it('a shared read that failed keeps the server\'s words, and Try again asks the server again', async () => {
  const fetchPlan = jest.fn()
    .mockRejectedValueOnce(new TripPlanReadError(503, { message: 'The plan is busy' }))
    .mockResolvedValue(planAnswer);
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" loadPlans={shareCardRead<TripPlanResult>(fetchPlan)} />);
  await waitFor(() => screen.getByText(/Couldn.t read this trip.s plan — The plan is busy/));
  await fireEvent.press(screen.getByTestId('plan-privacy-reread'));
  await waitFor(() => screen.getByTestId('plan-privacy-p1'));
  expect(fetchPlan).toHaveBeenCalledTimes(2);
});

it('a shared answer without the plan list is a failed read, never "no plans"', async () => {
  const loadPlans = jest.fn().mockResolvedValue({ canEdit: false, items: undefined });
  await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" loadPlans={loadPlans} />);
  await waitFor(() => screen.getByTestId('plan-privacy-read-failed'));
  expect(screen.queryByTestId('plan-privacy-empty')).toBeNull();
});

it.each(['viewer', 'trip'])('retires a pending manual retry when the %s changes', async kind => {
  let finish!: (value: typeof own) => void;
  const load = jest.fn()
    .mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ state: 'ok', data: [] });
  const view = await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} />);
  await fireEvent.press(await screen.findByTestId('plan-privacy-reread'));
  await view.rerender(<TripPlanPrivacyCard tripId={kind === 'trip' ? 't2' : 't1'}
    currentUserId={kind === 'viewer' ? 'next' : 'me'} load={load} />);
  await screen.findByTestId('plan-privacy-empty');
  await act(async () => finish(own));
  expect(screen.queryByTestId('plan-privacy-p1')).toBeNull();
  expect(screen.getByTestId('plan-privacy-empty')).toBeTruthy();
});

it('does not let an older manual retry overwrite a refreshed plan for the same viewer', async () => {
  let finish!: (value: typeof own) => void;
  const load = jest.fn().mockResolvedValueOnce({ state: 'unavailable', detail: 'offline' })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ state: 'ok', data: [] });
  const view = await render(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} loadPlans={jest.fn()} />);
  await fireEvent.press(await screen.findByTestId('plan-privacy-reread'));
  await view.rerender(<TripPlanPrivacyCard tripId="t1" currentUserId="me" load={load} loadPlans={jest.fn()} />);
  await screen.findByTestId('plan-privacy-empty');
  await act(async () => finish(own));
  expect(screen.queryByTestId('plan-privacy-p1')).toBeNull();
  expect(screen.getByTestId('plan-privacy-empty')).toBeTruthy();
});
