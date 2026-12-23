/**
 * MeetHereSheet — it offers only the people a meeting point can reach.
 *
 * "Trip crew" was sent without a trip, and "Event group" and "Buddy" without
 * invitees: the server stored a meeting point its creator alone could open, and
 * the sheet closed as if it had worked.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react-native';

// NOTE: the real module imports the Supabase client; createMeetup is all the sheet uses.
jest.mock('../../../services/meetups.ts', () => ({ createMeetup: jest.fn() }));

// NOTE: the real hook reads native insets, which do not exist under the test renderer.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: exhaustive for this sheet — the one navigation it makes.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

import { router } from 'expo-router';
import { createMeetup } from '../../../services/meetups.ts';
import type { MeetTarget } from '../../../features/map/meet/meetHereModel.ts';
import { point, type MapObject } from '../../../types/mapObjects.ts';
import { MeetHereSheet } from '../MeetHereSheet.tsx';

const mockCreate = createMeetup as jest.Mock;
const mockPush = router.push as jest.Mock;
const on = (kind: MapObject['kind'], over: Partial<MapObject> = {}): MeetTarget => ({
  kind: 'object',
  object: { id: `${kind}:1`, kind, geometry: point(16.05, 108.2), title: 'Harbour steps', privacyClass: 'place_level', renderingPriority: 40, ...over },
});
/** As the server projects them: a trip pin names its trip in its id, a meeting point in its payload. */
const tripPin = (trip: string) => on('trip_stop', { id: `trip:${trip}` });
const meetingPoint = (trip?: string) => on('meeting_point', { payload: trip ? { tripId: trip } : {} });
const PIN: MeetTarget = { kind: 'coordinate', lat: 16.05, lng: 108.2 };

const press = async (el: any) => { await act(async () => { fireEvent.press(el); }); };
const create = () => press(screen.getByLabelText('Create the meeting point'));
const chip = (label: string) => screen.getByRole('button', { name: label });
const selected = (label: string) => chip(label).props.accessibilityState?.selected;

const afterClosing = () => act(async () => { jest.runOnlyPendingTimers(); });

beforeEach(() => { jest.useFakeTimers(); mockCreate.mockResolvedValue({ ok: true, data: { id: 'm1' } }); });
afterEach(() => { cleanup(); jest.clearAllMocks(); jest.useRealTimers(); });

describe('who is offered', () => {
  it.each(['event', 'buddy_zone'] as const)(
    'on a %s without a trip: friends only, and friends are selected', async (kind) => {
      await render(<MeetHereSheet target={on(kind)} onClose={jest.fn()} />);
      for (const label of ['Trip crew', 'Event group', 'Buddy']) expect(screen.queryByText(label)).toBeNull();
      expect(selected('Friends')).toBe(true);
      await create();
      expect(mockCreate.mock.calls[0][0].visibility).toBe('friends');
    });

  it.each([
    ['a crew member without a trip on the map', on('crew_member'), undefined],
    ['a meeting point that does not say its trip', meetingPoint(), undefined],
    ['a meeting point that does not say its trip, on the map of another', meetingPoint(), 't1'],
  ])('%s: nobody is selected and nothing is sent until the person chooses', async (_what, target, tripId) => {
    await render(<MeetHereSheet target={target} tripId={tripId} onClose={jest.fn()} />);
    expect(screen.queryByText('Trip crew')).toBeNull();
    expect(selected('Friends')).toBe(false);
    expect(screen.getByText('Choose who may see this meeting point.')).toBeTruthy();
    await create();
    expect(mockCreate).not.toHaveBeenCalled();
    await press(chip('Friends'));
    await create();
    expect(mockCreate.mock.calls[0][0].visibility).toBe('friends');
  });

  it('with a trip the crew is offered, still without the groups nobody can be invited to', async () => {
    await render(<MeetHereSheet target={on('event')} tripId="t1" onClose={jest.fn()} />);
    expect(screen.getByText('Trip crew')).toBeTruthy();
    expect(screen.queryByText('Event group')).toBeNull();
    expect(screen.queryByText('Buddy')).toBeNull();
    expect(selected('Friends')).toBe(true);
  });
});

describe('what is sent', () => {
  it('the crew goes with its trip', async () => {
    const onClose = jest.fn();
    await render(<MeetHereSheet target={tripPin('t1')} tripId="t1" onClose={onClose} />);
    expect(selected('Trip crew')).toBe(true);
    await create();
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'trip', tripId: 't1' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await afterClosing();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it.each([undefined, 't1', 't2'])("a crew's meeting point goes to that crew, on the map of trip %s", async (tripId) => {
    await render(<MeetHereSheet target={meetingPoint('t2')} tripId={tripId} onClose={jest.fn()} />);
    expect(selected('Trip crew')).toBe(true);
    expect(selected('Friends')).toBe(false);
    expect(screen.queryByText(/the trip this place belongs to/) !== null).toBe(tripId !== 't2');
    await create();
    expect(mockCreate.mock.calls[0][0]).toMatchObject({ visibility: 'trip', tripId: 't2' });
  });

  it('friends are not tied to the trip on the map', async () => {
    await render(<MeetHereSheet target={PIN} tripId="t1" onClose={jest.fn()} />);
    await create();
    expect(mockCreate.mock.calls[0][0]).toMatchObject({ visibility: 'friends' });
    expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('tripId');
  });

  it('a trip that goes away takes a chosen crew with it', async () => {
    const view = await render(<MeetHereSheet target={PIN} tripId="t1" onClose={jest.fn()} />);
    await press(chip('Trip crew'));
    await view.rerender(<MeetHereSheet target={PIN} onClose={jest.fn()} />);
    expect(selected('Friends')).toBe(true);
    await create();
    expect(mockCreate.mock.calls[0][0].visibility).toBe('friends');
  });
});

describe('what the person is told', () => {
  it.each([
    [{ ok: true, data: { id: 'm1' } }, '/meetup/m1'],
    [{ ok: true, data: null }, '/meetups'],
  ])('friends are told nothing by the server: the sheet says so and goes on to where they are invited', async (answer, path) => {
    mockCreate.mockResolvedValue(answer);
    const onClose = jest.fn();
    await render(<MeetHereSheet target={PIN} onClose={onClose} />);
    expect(screen.getByText(/Your friends are not told yet/)).toBeTruthy();
    await create();
    expect(onClose).toHaveBeenCalledTimes(1);
    await afterClosing();
    expect(mockPush.mock.calls).toEqual([[path]]);
  });

  it("a refusal shows the server's words and keeps the sheet open", async () => {
    mockCreate.mockResolvedValue({ ok: false, data: null, message: 'Must be accepted trip member to create a trip meetup' });
    const onClose = jest.fn(); const onCreated = jest.fn();
    await render(<MeetHereSheet target={tripPin('t1')} tripId="t1" onClose={onClose} onCreated={onCreated} />);
    await create();
    expect(screen.getByText('Must be accepted trip member to create a trip meetup')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('the map keeps the sheet mounted: the next target starts clean, with its own audience', async () => {
    mockCreate.mockResolvedValue({ ok: false, data: null, message: 'Refused' });
    const view = await render(<MeetHereSheet target={null} tripId="t1" onClose={jest.fn()} />);
    await view.rerender(<MeetHereSheet target={PIN} tripId="t1" onClose={jest.fn()} />);
    await act(async () => { fireEvent.changeText(screen.getByLabelText('Meeting title'), 'Swim'); });
    await create();
    expect(screen.getByText('Refused')).toBeTruthy();
    await view.rerender(<MeetHereSheet target={tripPin('t1')} tripId="t1" onClose={jest.fn()} />);
    expect(screen.queryByText('Refused')).toBeNull();
    expect(screen.getByLabelText('Meeting title').props.value).toBe('');
    expect(selected('Trip crew')).toBe(true);
  });

  it('an answer for a target the person has left does not close the next one', async () => {
    let finish!: (v: unknown) => void;
    mockCreate.mockReturnValue(new Promise((r) => { finish = r; }));
    const onClose = jest.fn();
    const view = await render(<MeetHereSheet target={PIN} onClose={onClose} />);
    await create();
    await view.rerender(<MeetHereSheet target={on('event')} onClose={onClose} />);
    await act(async () => { finish({ ok: true, data: { id: 'm1' } }); });
    expect(onClose).not.toHaveBeenCalled();
    await afterClosing();
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByText('Create meeting point')).toBeTruthy();
  });
});

it('the map gives the sheet its current trip', () => {
  const map = readFileSync(join(__dirname, '../../../../app/map/index.tsx'), 'utf8');
  expect(map).toMatch(/<MeetHereSheet\s[^>]*\btripId=\{tripId\}/);
});
