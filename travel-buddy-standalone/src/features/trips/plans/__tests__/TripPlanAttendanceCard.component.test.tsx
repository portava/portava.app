/**
 * census-trips TR149 (§9.1 attendance; populates TR83): TripPlanAttendanceCard
 * — who's going on each plan, and the viewer's own answer, set through the
 * kernel and shown only on its word.
 *
 * RNTL v14: always await render() and fireEvent.
 */
import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';

import { TripPlanAttendanceCard } from '../TripPlanAttendanceCard.tsx';
import type { StructureRead, TripStructure } from '../../planning/tripDecisions.ts';
import type { TripPlanResult } from '../../planning/tripPlan.ts';

const P1 = '55555555-5555-4555-8555-555555555555';
const P2 = '66666666-6666-4666-8666-666666666666';
const P3 = '77777777-7777-4777-8777-777777777777';
const recorded = { state: 'recorded' as const, duplicate: false };

function plans(items: Array<{ id: string; title: string; status?: string }>): TripPlanResult {
  return { items: items.map((p) => ({ status: 'tentative', ...p })) as unknown as TripPlanResult['items'], canEdit: true };
}
function structureOf(planAttendance: TripStructure['planAttendance']): StructureRead {
  return { state: 'ok', structure: { tripId: 't1', stages: [], legs: [], commitments: [], planAttendance, outcomes: [], orphanedLegs: [], orphanedCommitments: [], orphanedAttendance: [] } };
}

it('lists open plans with the server\'s going count and the viewer\'s own answer; closed plans are not offered', async () => {
  const loadPlans = jest.fn().mockResolvedValue(plans([{ id: P1, title: 'Dinner' }, { id: P2, title: 'Boat trip' }, { id: P3, title: 'Museum', status: 'cancelled' }]));
  const loadStructure = jest.fn().mockResolvedValue(structureOf([
    { planId: P1, participants: [{ userId: 'me', attendanceState: 'maybe', role: null }, { userId: 'ana', attendanceState: 'going', role: null }, { userId: 'bo', attendanceState: 'interested', role: null }], goingUserIds: ['ana'] },
  ]));
  await render(<TripPlanAttendanceCard tripId="t1" currentUserId="me" loadPlans={loadPlans} loadStructure={loadStructure} />);
  await waitFor(() => screen.getByTestId('plan-attendance-card'));
  expect(screen.getByTestId(`plan-attendance-summary-${P1}`).props.children).toEqual(['1 going', ' · ', 'You: Maybe']);
  expect(screen.getByTestId(`plan-attendance-summary-${P2}`).props.children).toEqual(['No one has answered yet', ' · ', "You haven't answered"]);
  expect(screen.queryByTestId(`plan-attendance-${P3}`)).toBeNull();
  expect(screen.getByTestId(`plan-attendance-${P1}-maybe`).props.accessibilityState).toEqual({ selected: true, disabled: true });
  expect(screen.getByTestId(`plan-attendance-${P1}-leave`)).toBeTruthy();
  expect(screen.queryByTestId(`plan-attendance-${P2}-leave`)).toBeNull();
  expect(screen.getByLabelText("Can't go: Boat trip")).toBeTruthy();
});

it('answering sends the viewer\'s move with a fresh key, says "Answer saved" on the kernel\'s word, and re-reads who is going', async () => {
  const loadStructure = jest.fn()
    .mockResolvedValueOnce(structureOf([]))
    .mockResolvedValue(structureOf([{ planId: P1, participants: [{ userId: 'me', attendanceState: 'going', role: null }], goingUserIds: ['me'] }]));
  const answer = jest.fn().mockResolvedValue(recorded);
  await render(<TripPlanAttendanceCard tripId="t1" currentUserId="me" loadPlans={jest.fn().mockResolvedValue(plans([{ id: P1, title: 'Dinner' }]))} loadStructure={loadStructure} answer={answer} />);
  await waitFor(() => screen.getByTestId(`plan-attendance-${P1}-going`));
  await fireEvent.press(screen.getByTestId(`plan-attendance-${P1}-going`));
  await waitFor(() => screen.getByTestId(`plan-attendance-recorded-${P1}`));
  expect(answer).toHaveBeenCalledWith('t1', P1, null, 'going', expect.stringMatching(new RegExp(`^attendance:${P1}:going:`)));
  expect(screen.getByText('Answer saved')).toBeTruthy();
  await waitFor(() => expect(screen.getByTestId(`plan-attendance-summary-${P1}`).props.children).toEqual(['1 going', ' · ', 'You: Going']));
});

it('Leave sends the leave from the answer held, and says so', async () => {
  const answer = jest.fn().mockResolvedValue(recorded);
  await render(<TripPlanAttendanceCard tripId="t1" currentUserId="me" loadPlans={jest.fn().mockResolvedValue(plans([{ id: P1, title: 'Dinner' }]))}
    loadStructure={jest.fn().mockResolvedValue(structureOf([{ planId: P1, participants: [{ userId: 'me', attendanceState: 'going', role: null }], goingUserIds: ['me'] }]))} answer={answer} />);
  await waitFor(() => screen.getByTestId(`plan-attendance-${P1}-leave`));
  await fireEvent.press(screen.getByTestId(`plan-attendance-${P1}-leave`));
  await waitFor(() => screen.getByText('You left this plan'));
  expect(answer).toHaveBeenCalledWith('t1', P1, 'going', 'leave', expect.any(String));
});

it('a refusal is shown with its reason and nothing claims an answer', async () => {
  const answer = jest.fn().mockResolvedValue({ state: 'refused', reason: 'TRIP_PLAN_NOT_FOUND', detail: 'that plan is no longer on this trip' });
  await render(<TripPlanAttendanceCard tripId="t1" currentUserId="me" loadPlans={jest.fn().mockResolvedValue(plans([{ id: P1, title: 'Dinner' }]))} loadStructure={jest.fn().mockResolvedValue(structureOf([]))} answer={answer} />);
  await waitFor(() => screen.getByTestId(`plan-attendance-${P1}-maybe`));
  await fireEvent.press(screen.getByTestId(`plan-attendance-${P1}-maybe`));
  await waitFor(() => screen.getByTestId(`plan-attendance-refused-${P1}`));
  expect(screen.getByText(/Not changed: that plan is no longer on this trip/)).toBeTruthy();
  expect(screen.queryByTestId(`plan-attendance-recorded-${P1}`)).toBeNull();
});

it('an unreachable kernel says nothing was changed, and Try again re-sends THE SAME answer and key', async () => {
  const answer = jest.fn().mockResolvedValueOnce({ state: 'unavailable', detail: 'network error' }).mockResolvedValueOnce(recorded);
  const loadStructure = jest.fn().mockResolvedValue(structureOf([]));
  await render(<TripPlanAttendanceCard tripId="t1" currentUserId="me" loadPlans={jest.fn().mockResolvedValue(plans([{ id: P1, title: 'Dinner' }]))} loadStructure={loadStructure} answer={answer} />);
  await waitFor(() => screen.getByTestId(`plan-attendance-${P1}-cant_go`));
  await fireEvent.press(screen.getByTestId(`plan-attendance-${P1}-cant_go`));
  await waitFor(() => screen.getByTestId(`plan-attendance-unavailable-${P1}`));
  expect(screen.getByText(/We could not confirm this change\. Trying again is safe/)).toBeTruthy();
  expect(loadStructure).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByTestId(`plan-attendance-retry-${P1}`));
  await waitFor(() => screen.getByText('Answer saved'));
  expect(answer).toHaveBeenCalledTimes(2);
  expect(answer.mock.calls[1]).toEqual(answer.mock.calls[0]);
});

it('a failed read of the plans or of who is going is said, not drawn as nobody going; Try again reads both again', async () => {
  const loadPlans = jest.fn().mockRejectedValueOnce(new Error('fetchTripPlan 503')).mockResolvedValue(plans([{ id: P1, title: 'Dinner' }]));
  const loadStructure = jest.fn().mockResolvedValue(structureOf([]));
  await render(<TripPlanAttendanceCard tripId="t1" currentUserId="me" loadPlans={loadPlans} loadStructure={loadStructure} />);
  await waitFor(() => screen.getByTestId('plan-attendance-read-failed'));
  expect(screen.getByText(/plans and who.s going\. That isn.t the same as nobody going\.$/)).toBeTruthy();
  await fireEvent.press(screen.getByTestId('plan-attendance-reread'));
  await waitFor(() => screen.getByTestId('plan-attendance-card'));
  expect(loadStructure).toHaveBeenCalledTimes(2);
});

it('signed out draws nothing; a trip with no open plans draws nothing', async () => {
  const { unmount } = await render(<TripPlanAttendanceCard tripId="t1" currentUserId="me" loadPlans={jest.fn().mockResolvedValue(plans([{ id: P1, title: 'Dinner' }]))} loadStructure={jest.fn().mockResolvedValue({ state: 'off' })} />);
  await waitFor(() => expect(screen.queryByTestId('plan-attendance-loading')).toBeNull());
  expect(screen.queryByTestId('plan-attendance-card')).toBeNull();
  await unmount();
  await render(<TripPlanAttendanceCard tripId="t1" currentUserId="me" loadPlans={jest.fn().mockResolvedValue(plans([{ id: P1, title: 'Dinner', status: 'done' }]))} loadStructure={jest.fn().mockResolvedValue(structureOf([]))} />);
  await waitFor(() => expect(screen.queryByTestId('plan-attendance-loading')).toBeNull());
  expect(screen.queryByTestId('plan-attendance-card')).toBeNull();
});

it.each(['viewer', 'trip'])('retires a pending answer and its follow-up read when the %s changes', async kind => {
  let finish!: (value: typeof recorded) => void;
  const answer = jest.fn().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const loadStructure = jest.fn().mockResolvedValue(structureOf([]));
  const loadPlans = jest.fn().mockResolvedValueOnce(plans([{ id: P1, title: 'Dinner' }]))
    .mockResolvedValue(plans([{ id: P1, title: 'Next plan' }]));
  const props = { loadStructure, loadPlans, answer };
  const view = await render(<TripPlanAttendanceCard tripId="t1" currentUserId="me" {...props} />);
  await fireEvent.press(await screen.findByTestId(`plan-attendance-${P1}-going`));
  await view.rerender(<TripPlanAttendanceCard tripId={kind === 'trip' ? 't2' : 't1'}
    currentUserId={kind === 'viewer' ? 'next' : 'me'} {...props} />);
  await act(async () => finish(recorded));
  expect(screen.queryByText('Answer saved')).toBeNull();
  expect(await screen.findByText('Next plan')).toBeTruthy();
  expect(loadStructure).toHaveBeenCalledTimes(2);
  expect(loadStructure.mock.calls[1][0]).toBe(kind === 'trip' ? 't2' : 't1');
});

it('a longer trip opens only the first plan still waiting for an answer; the others open on a tap, and an answered one stays open', async () => {
  const mine = (planId: string) => ({ planId, participants: [{ userId: 'me', attendanceState: 'going' as const, role: null }], goingUserIds: ['me'] });
  const loadStructure = jest.fn().mockResolvedValueOnce(structureOf([mine(P1)])).mockResolvedValue(structureOf([mine(P1), mine(P2)]));
  await render(<TripPlanAttendanceCard tripId="t1" currentUserId="me" loadStructure={loadStructure} answer={jest.fn().mockResolvedValue(recorded)}
    loadPlans={jest.fn().mockResolvedValue(plans([{ id: P1, title: 'Dinner' }, { id: P2, title: 'Boat trip' }, { id: P3, title: 'Museum' }]))} />);
  await waitFor(() => screen.getByTestId(`plan-attendance-${P2}-going`));
  expect(screen.queryByTestId(`plan-attendance-${P1}-going`)).toBeNull();
  expect(screen.queryByTestId(`plan-attendance-${P3}-going`)).toBeNull();
  expect(screen.getByTestId(`plan-attendance-summary-${P1}`).props.children).toEqual(['1 going', ' · ', 'You: Going']);
  await fireEvent.press(screen.getByTestId(`plan-attendance-${P2}-going`));
  await waitFor(() => screen.getByTestId(`plan-attendance-${P3}-going`));
  expect(screen.getByTestId(`plan-attendance-${P2}-going`)).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Change your answer: Dinner'));
  expect(screen.getByTestId(`plan-attendance-${P1}-leave`)).toBeTruthy();
});
