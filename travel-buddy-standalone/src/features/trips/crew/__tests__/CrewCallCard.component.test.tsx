/**
 * CrewCallCard — Start vs Join affordance for the crew voice room:
 * "Start Crew Call" when no room is live, "Join Crew Call · N people"
 * while one is, and hidden entirely for non-members.
 */
import React from 'react';
import { render, fireEvent, act, waitFor } from '@testing-library/react-native';
import { changeSession } from '../../../../context/__tests__/callOwnerFixture.ts';

const mockGetCrewCall = jest.fn();
// NOTE: exhaustive by design — CrewCallCard imports only getCrewCall from the calls service.
jest.mock('../../../../services/calls.ts', () => ({
  getCrewCall: (...args: any[]) => mockGetCrewCall(...args),
}));

const mockActions = {
  startCrewCall: jest.fn(async () => true),
  setMinimized: jest.fn(),
};
let mockState: any;
// NOTE: exhaustive by design — the card reads state/actions only through these hooks.
jest.mock('../../../../context/CallContext.tsx', () => ({
  useCallState: () => mockState,
  useCallActions: () => mockActions,
}));

let mockSignal: ((event: unknown) => void) | undefined;
// NOTE: exhaustive by design — the card only subscribes for group events.
jest.mock('../../../../services/telegraphRealtimeService.ts', () => ({
  telegraphRealtime: { subscribe: (cb: (event: unknown) => void) => {
    mockSignal = cb;
    return () => { mockSignal = undefined; };
  } },
}));

import { CrewCallCard } from '../CrewCallCard.tsx';

beforeEach(() => {
  jest.clearAllMocks();
  mockState = { session: null };
});

afterEach(async () => { await act(async () => {}); });

const liveSession = {
  id: 'g1', callType: 'group_voice', contextType: 'trip_crew', contextId: 'trip-1',
  threadId: null, startedBy: 'u9', status: 'active',
  startedAt: '2026-07-19T10:00:00Z', connectedAt: '2026-07-19T10:00:01Z', endedAt: null,
};

test('no live room → Start Crew Call, pressing starts the crew call', async () => {
  mockGetCrewCall.mockResolvedValue({ ok: true, data: { session: null, participantCount: 0 }, error: null });
  const view = await render(<CrewCallCard tripId="trip-1" />);
  await waitFor(() => expect(view.getByText('Start Crew Call')).toBeTruthy());

  await fireEvent.press(view.getByLabelText('Start Crew Call'));
  await waitFor(() => expect(mockActions.startCrewCall).toHaveBeenCalledWith({ tripId: 'trip-1' }));
});

test('live room → Join Crew Call · N people; joining routes through startCrewCall', async () => {
  mockGetCrewCall.mockResolvedValue({ ok: true, data: { session: liveSession, participantCount: 4 }, error: null });
  const view = await render(<CrewCallCard tripId="trip-1" />);
  await waitFor(() => expect(view.getByText('Join Crew Call · 4 people')).toBeTruthy());
  expect(view.getByText('A voice room is live for your crew.')).toBeTruthy();

  await fireEvent.press(view.getByLabelText('Join Crew Call · 4 people'));
  await waitFor(() => expect(mockActions.startCrewCall).toHaveBeenCalledWith({ tripId: 'trip-1' }));
});

test('already in this crew call → restore affordance instead of re-join', async () => {
  mockGetCrewCall.mockResolvedValue({ ok: true, data: { session: liveSession, participantCount: 4 }, error: null });
  mockState = { session: liveSession };
  const view = await render(<CrewCallCard tripId="trip-1" />);
  await waitFor(() => expect(view.getByText("You're in this Crew Call")).toBeTruthy());

  await fireEvent.press(view.getByLabelText("You're in this Crew Call"));
  expect(mockActions.setMinimized).toHaveBeenCalledWith(false);
  expect(mockActions.startCrewCall).not.toHaveBeenCalled();
});

test('non-member (presence denied) renders nothing', async () => {
  mockGetCrewCall.mockResolvedValue({ ok: false, data: null, error: 'not_crew_member' });
  const view = await render(<CrewCallCard tripId="trip-1" />);
  await waitFor(() => expect(mockGetCrewCall).toHaveBeenCalled());
  await act(async () => {});
  expect(view.queryByText('Start Crew Call')).toBeNull();
  expect(view.toJSON()).toBeNull();
});

const live = { ok: true, data: { session: liveSession, participantCount: 4 } };
const signal = () => mockSignal?.({ type: 'call.group_started', payload: { session: liveSession } });

test('an unavailable read cannot show a start button or retain prior presence', async () => {
  mockGetCrewCall.mockResolvedValueOnce({ ok: false, error: 'unavailable' }).mockResolvedValueOnce(live)
    .mockResolvedValueOnce({ ok: false, error: 'unavailable' });
  const view = await render(<CrewCallCard tripId="trip-1" />);
  expect(view.toJSON()).toBeNull();
  await act(async () => { signal(); });
  expect(view.getByLabelText(/4 people/)).toBeTruthy();
  await act(async () => { signal(); });
  expect(view.toJSON()).toBeNull();
});

test('a denial supersedes earlier presence, then fresh membership restores the button', async () => {
  let finish!: (data: unknown) => void;
  mockGetCrewCall.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ ok: false, error: 'not_crew_member' }).mockResolvedValueOnce(live);
  const view = await render(<CrewCallCard tripId="trip-1" />);
  await act(async () => { signal(); });
  await act(async () => { finish(live); });
  expect(view.toJSON()).toBeNull();
  await act(async () => { signal(); });
  expect(view.getByLabelText(/4 people/)).toBeTruthy();
});

test('a late count cannot replace a different trip or a new sign-in', async () => {
  let finish!: (data: unknown) => void;
  mockGetCrewCall.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ ok: true, data: { session: null, participantCount: 0 } })
    .mockResolvedValueOnce({ ok: false, error: 'not_crew_member' });
  const view = await render(<CrewCallCard tripId="trip-1" />);
  await view.rerender(<CrewCallCard tripId="trip-2" />);
  await act(async () => { finish(live); });
  expect(view.getByLabelText('Start Crew Call')).toBeTruthy();
  await act(async () => { changeSession('me'); });
  expect(view.toJSON()).toBeNull();
});

test('an empty live room never invents one participant', async () => {
  mockGetCrewCall.mockResolvedValue({ ...live, data: { ...live.data, participantCount: 0 } });
  const view = await render(<CrewCallCard tripId="trip-1" />);
  expect(view.getByLabelText(/0 people/)).toBeTruthy();
});

test('blocks duplicate joins, announces a refusal and supports a deliberate retry', async () => {
  let answer!: (ok: boolean) => void;
  mockGetCrewCall.mockResolvedValue(live);
  mockActions.startCrewCall.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
  const view = await render(<CrewCallCard tripId="trip-1" />);
  const button = () => view.getByLabelText(/4 people/);
  await fireEvent.press(button());
  await fireEvent.press(button());
  expect(mockActions.startCrewCall).toHaveBeenCalledTimes(1);
  expect(button().props.accessibilityState.busy).toBe(true);
  await act(async () => { answer(false); });
  expect(view.getByRole('alert')).toBeTruthy();
  await fireEvent.press(button());
  expect(mockActions.startCrewCall).toHaveBeenCalledTimes(2);
  expect(view.queryByRole('alert')).toBeNull();
});
