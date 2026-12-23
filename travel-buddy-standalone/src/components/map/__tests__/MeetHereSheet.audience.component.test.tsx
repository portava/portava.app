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

import { createMeetup } from '../../../services/meetups.ts';
import type { MeetTarget } from '../../../features/map/meet/meetHereModel.ts';
import { point, type MapObject } from '../../../types/mapObjects.ts';
import { MeetHereSheet } from '../MeetHereSheet.tsx';

const mockCreate = createMeetup as jest.Mock;
const on = (kind: MapObject['kind'], title = 'Harbour steps'): MeetTarget => ({
  kind: 'object',
  object: { id: `${kind}:1`, kind, geometry: point(16.05, 108.2), title, privacyClass: 'place_level', renderingPriority: 40 },
});
const PIN: MeetTarget = { kind: 'coordinate', lat: 16.05, lng: 108.2 };

const press = async (el: any) => { await act(async () => { fireEvent.press(el); }); };
const create = () => press(screen.getByLabelText('Create the meeting point'));
const chip = (label: string) => screen.getByRole('button', { name: label });
const selected = (label: string) => chip(label).props.accessibilityState?.selected;

beforeEach(() => { mockCreate.mockResolvedValue({ ok: true, data: { id: 'm1' } }); });
afterEach(() => { cleanup(); jest.clearAllMocks(); });

describe('who is offered', () => {
  it.each(['crew_member', 'trip_stop', 'event', 'buddy_zone'] as const)(
    'on a %s without a trip: friends only, and friends are selected', async (kind) => {
      await render(<MeetHereSheet target={on(kind)} onClose={jest.fn()} />);
      for (const label of ['Trip crew', 'Event group', 'Buddy']) expect(screen.queryByText(label)).toBeNull();
      expect(selected('Friends')).toBe(true);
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
    await render(<MeetHereSheet target={on('trip_stop')} tripId="t1" onClose={onClose} />);
    expect(selected('Trip crew')).toBe(true);
    await create();
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'trip', tripId: 't1' }));
    expect(onClose).toHaveBeenCalledTimes(1);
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
  it("a refusal shows the server's words and keeps the sheet open", async () => {
    mockCreate.mockResolvedValue({ ok: false, data: null, message: 'Must be accepted trip member to create a trip meetup' });
    const onClose = jest.fn(); const onCreated = jest.fn();
    await render(<MeetHereSheet target={on('trip_stop')} tripId="t1" onClose={onClose} onCreated={onCreated} />);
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
    await view.rerender(<MeetHereSheet target={on('trip_stop')} tripId="t1" onClose={jest.fn()} />);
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
    expect(screen.getByText('Create meeting point')).toBeTruthy();
  });
});

it('the map gives the sheet its current trip', () => {
  const map = readFileSync(join(__dirname, '../../../../app/map/index.tsx'), 'utf8');
  expect(map).toMatch(/<MeetHereSheet\s[^>]*\btripId=\{tripId\}/);
});
