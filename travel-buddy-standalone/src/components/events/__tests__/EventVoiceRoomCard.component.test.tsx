/**
 * EventVoiceRoomCard — event-page entry states for the Event Voice Room:
 * hosts see Start, attendees see nothing until live, live shows the join
 * affordance with the listening count, denied users see nothing at all.
 */
import React from 'react';
import { render, fireEvent, act, waitFor } from '@testing-library/react-native';

const mockGetEventRoom = jest.fn();
let mockViewer = 'att';
let mockFocus = true;
let mockSignal: ((evt: unknown) => void) | undefined;
// NOTE: the real card owns focus cleanup. The fixture drives leaving and returning.
jest.mock('../../../hooks/usePrivateSurfaceKey.ts', () => ({
  usePrivateFocusEffect: (start: () => () => void) => {
    const active = mockFocus;
    require('react').useEffect(() => active ? start() : undefined, [active, start]);
  },
}));
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => {
    const ownerId = mockViewer;
    return { ownerId, sessionId: 'fixture', isCurrent: () => ownerId === mockViewer };
  },
}));
// NOTE: exhaustive by design — the card imports only getEventRoom from the calls service.
jest.mock('../../../services/calls.ts', () => ({
  getEventRoom: (...args: any[]) => mockGetEventRoom(...args),
}));

const mockActions = {
  startEventRoom: jest.fn(async () => true),
  joinEventRoom: jest.fn(async () => true),
  setMinimized: jest.fn(),
};
let mockState: any;
// NOTE: exhaustive by design — the card reads state/actions only through these hooks.
jest.mock('../../../context/CallContext.tsx', () => ({
  useCallState: () => mockState,
  useCallActions: () => mockActions,
}));

// NOTE: exhaustive by design — the card only subscribes for group events.
jest.mock('../../../services/telegraphRealtimeService.ts', () => ({
  telegraphRealtime: { subscribe: (cb: (evt: unknown) => void) => { mockSignal = cb; return () => { mockSignal = undefined; }; } },
}));

import { EventVoiceRoomCard } from '../EventVoiceRoomCard.tsx';

beforeEach(() => {
  jest.clearAllMocks();
  mockViewer = 'att'; mockFocus = true; mockSignal = undefined;
  mockGetEventRoom.mockReset();
  mockState = { session: null };
});

const liveSession = {
  id: 'evc-1', callType: 'group_voice', contextType: 'event', contextId: 'event-1',
  threadId: null, startedBy: 'host-1', status: 'active',
  startedAt: '2026-07-19T10:00:00Z', connectedAt: '2026-07-19T10:00:01Z', endedAt: null,
};

test('host, no live room → Start Voice Room routes through startEventRoom', async () => {
  mockGetEventRoom.mockResolvedValue({ ok: true, data: { session: null, participantCount: 0, canStart: true }, error: null });
  const view = await render(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  await waitFor(() => expect(view.getByText('Start Voice Room')).toBeTruthy());

  await fireEvent.press(view.getByLabelText('Start Voice Room'));
  await waitFor(() => expect(mockActions.startEventRoom).toHaveBeenCalledWith({ eventId: 'event-1' }));
  expect(mockActions.joinEventRoom).not.toHaveBeenCalled();
  await view.unmount();
});

test('attendee, no live room → renders nothing (no start affordance)', async () => {
  mockGetEventRoom.mockResolvedValue({ ok: true, data: { session: null, participantCount: 0, canStart: false }, error: null });
  const view = await render(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  await waitFor(() => expect(mockGetEventRoom).toHaveBeenCalled());
  await act(async () => {});
  expect(view.toJSON()).toBeNull();
  await view.unmount();
});

test('live room → Live Voice Room · N listening; joining uses joinEventRoom with the call id', async () => {
  mockGetEventRoom.mockResolvedValue({ ok: true, data: { session: liveSession, participantCount: 12, canStart: false }, error: null });
  const view = await render(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  await waitFor(() => expect(view.getByText('Live Voice Room · 12 listening')).toBeTruthy());
  expect(view.getByText('Join to listen — raise your hand to speak.')).toBeTruthy();

  await fireEvent.press(view.getByLabelText('Live Voice Room · 12 listening'));
  await waitFor(() => expect(mockActions.joinEventRoom).toHaveBeenCalledWith({ callId: 'evc-1' }));
  expect(mockActions.startEventRoom).not.toHaveBeenCalled();
  await view.unmount();
});

test('already in this room → restore affordance instead of re-join', async () => {
  mockGetEventRoom.mockResolvedValue({ ok: true, data: { session: liveSession, participantCount: 3, canStart: false }, error: null });
  mockState = { session: liveSession };
  const view = await render(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  await waitFor(() => expect(view.getByText("You're in this Voice Room")).toBeTruthy());

  await fireEvent.press(view.getByLabelText("You're in this Voice Room"));
  expect(mockActions.setMinimized).toHaveBeenCalledWith(false);
  expect(mockActions.joinEventRoom).not.toHaveBeenCalled();
  await view.unmount();
});

test('outside the event context (denied) renders nothing', async () => {
  mockGetEventRoom.mockResolvedValue({ ok: false, data: null, error: 'not_event_eligible' });
  const view = await render(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  await waitFor(() => expect(mockGetEventRoom).toHaveBeenCalled());
  await act(async () => {});
  expect(view.toJSON()).toBeNull();
  await view.unmount();
});

// NOTE: kept last — rendering with a foreign in-progress session corrupts the
// next render in this file under React 19 + RNTL scheduling.
test('in another call → pressing the live card does not join', async () => {
  mockGetEventRoom.mockResolvedValue({ ok: true, data: { session: liveSession, participantCount: 3, canStart: false }, error: null });
  mockState = { session: { ...liveSession, id: 'other', contextType: 'trip_crew', contextId: 'trip-9' } };
  const view = await render(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  await waitFor(() => expect(view.getByText('Live Voice Room · 3 listening')).toBeTruthy());
  await fireEvent.press(view.getByLabelText('Live Voice Room · 3 listening'));
  await act(async () => {});
  expect(mockActions.joinEventRoom).not.toHaveBeenCalled();
  expect(mockActions.startEventRoom).not.toHaveBeenCalled();
  await view.unmount();
});

const present = { ok: true, data: { session: liveSession, participantCount: 3, canStart: false } };
const denied = { ok: false, data: null, error: 'not_event_eligible' };
const signal = () => mockSignal?.({ type: 'call.group_started', payload: { session: liveSession } });
test('a current grant after denial restores the room and late replies cannot resurrect revoked access', async () => {
  let finish!: (value: unknown) => void;
  mockGetEventRoom.mockResolvedValueOnce(denied).mockResolvedValueOnce(present)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(denied);
  const ui = await render(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  expect(ui.toJSON()).toBeNull();
  await act(async () => { signal(); });
  expect(ui.getByText(/3 listening/)).toBeTruthy();
  await act(async () => { signal(); });
  await act(async () => { signal(); });
  await act(async () => { finish(present); });
  expect(ui.toJSON()).toBeNull();
  await ui.unmount();
});

test('leaving stops room updates, removes private presence and verifies on return', async () => {
  mockGetEventRoom.mockResolvedValueOnce(present).mockResolvedValueOnce(denied);
  const ui = await render(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  expect(ui.getByText(/3 listening/)).toBeTruthy();
  mockFocus = false;
  await ui.rerender(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  expect(ui.toJSON()).toBeNull();
  expect(mockSignal).toBeUndefined();
  mockFocus = true;
  await ui.rerender(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  expect(mockGetEventRoom).toHaveBeenCalledTimes(2);
  expect(ui.toJSON()).toBeNull();
  await ui.unmount();
});

test('repeated join dispatches once and a changed viewer cannot act on old presence', async () => {
  mockGetEventRoom.mockResolvedValue(present);
  let done!: (value: boolean) => void;
  mockActions.joinEventRoom.mockReturnValueOnce(new Promise<boolean>(resolve => { done = resolve; }));
  const ui = await render(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  const button = ui.getByLabelText(/3 listening/);
  await act(async () => { void fireEvent.press(button); void fireEvent.press(button); });
  expect(mockActions.joinEventRoom).toHaveBeenCalledTimes(1);
  expect(ui.getByLabelText(/3 listening/).props.accessibilityState.busy).toBe(true);
  await act(async () => { done(false); });
  expect(ui.getByRole('alert')).toBeTruthy();
  mockViewer = 'ben';
  await fireEvent.press(ui.getByLabelText(/3 listening/));
  expect(mockActions.joinEventRoom).toHaveBeenCalledTimes(1);
  await ui.unmount();
});

test('a late reply from a replaced event cannot overwrite the new live room', async () => {
  let finish!: (value: unknown) => void;
  mockGetEventRoom.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ ok: true, data: { session: { ...liveSession, contextId: 'event-2' }, participantCount: 4, canStart: false } });
  const ui = await render(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  await ui.rerender(<EventVoiceRoomCard viewerId="att" eventId="event-2" />);
  await act(async () => { finish(present); });
  expect(ui.getByText(/4 listening/)).toBeTruthy();
  await ui.unmount();
});

test('an open room without joined listeners does not invent a participant', async () => {
  mockGetEventRoom.mockResolvedValueOnce({ ...present, data: { ...present.data, participantCount: 0 } });
  const ui = await render(<EventVoiceRoomCard viewerId="att" eventId="event-1" />);
  expect(ui.getByText(/0 listening/)).toBeTruthy();
  await ui.unmount();
});
