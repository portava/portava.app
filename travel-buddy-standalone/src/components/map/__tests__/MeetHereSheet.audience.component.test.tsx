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
import { Alert } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react-native';

// NOTE: the real module imports the Supabase client; createMeetup and getMeetup are all the sheet uses.
jest.mock('../../../services/meetups.ts', () => ({ createMeetup: jest.fn(), getMeetup: jest.fn(), NO_ANSWER: 'no_answer' }));

// NOTE: the real hook reads native insets, which do not exist under the test renderer.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: exhaustive for this sheet — the one navigation it makes.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

import { router } from 'expo-router';
import { createMeetup, getMeetup } from '../../../services/meetups.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import type { MeetTarget } from '../../../features/map/meet/meetHereModel.ts';
import { point, type MapObject } from '../../../types/mapObjects.ts';
import { MeetHereSheet } from '../MeetHereSheet.tsx';

const mockCreate = createMeetup as jest.Mock;
const mockRead = getMeetup as jest.Mock;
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

beforeEach(() => { jest.useFakeTimers(); mockRead.mockResolvedValue({ ok: true, data: { id: 'm1', status: 'active' } }); mockCreate.mockResolvedValue({ ok: true, data: { id: 'm1' } }); });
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
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate.mock.calls[0][0]).toMatchObject({ visibility: 'trip', tripId: 't1' });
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
  // It stood in the empty field, on one line, and the name of the place was cut off at 320.
  it('the name the meetup gets when none is written stands whole below the field', async () => {
    await render(<MeetHereSheet target={on('event')} onClose={jest.fn()} />);
    expect(screen.getByLabelText('Meeting title').props.placeholder).toBe('What’s the plan?');
    const line = screen.getByText('If you leave this empty, the meeting point is called “Harbour steps”.');
    expect(line.props.numberOfLines).toBeUndefined();
    await create();
    expect(mockCreate.mock.calls[0]![0]).toMatchObject({ title: 'Harbour steps' });
  });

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
    mockCreate.mockResolvedValue({ ok: false, data: null, message: 'You cannot meet here.' });
    const view = await render(<MeetHereSheet target={null} tripId="t1" onClose={jest.fn()} />);
    await view.rerender(<MeetHereSheet target={PIN} tripId="t1" onClose={jest.fn()} />);
    await act(async () => { fireEvent.changeText(screen.getByLabelText('Meeting title'), 'Swim'); });
    await create();
    expect(screen.getByText('You cannot meet here.')).toBeTruthy();
    await view.rerender(<MeetHereSheet target={tripPin('t1')} tripId="t1" onClose={jest.fn()} />);
    expect(screen.queryByText('You cannot meet here.')).toBeNull();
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

// CB146: the answer used to open the meetup over whatever screen the person was on by then.
describe('an answer that comes when the person is no longer there', () => {
  const OK = { ok: true, data: { id: 'm1' } };
  const REFUSED = { ok: false, data: null, message: 'You are no longer on this trip' };
  let front = true;
  let finish: ((v: unknown) => void)[] = [];
  let alert: jest.SpyInstance;
  let now = Date.now();
  const onMap = (target: MeetTarget | null, props: Partial<React.ComponentProps<typeof MeetHereSheet>> = {}) => (
    <NavigationContext.Provider value={{ isFocused: () => front } as never}>
      <MeetHereSheet target={target} onClose={jest.fn()} {...props} />
    </NavigationContext.Provider>
  );
  const answer = (v: unknown, call = 0) => act(async () => { finish[call](v); });

  beforeEach(() => {
    front = true;
    finish = [];
    jest.setSystemTime(now += 3_600_000); // a meeting point kept from the test before is over
    mockCreate.mockImplementation(() => new Promise((r) => { finish.push(r); }));
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    setDiscoveryViewerFromSession('viewer');
  });
  afterEach(async () => {
    await act(async () => { finish.forEach((f) => f(REFUSED)); }); // a request still under way would answer the next test
    alert.mockRestore();
    setDiscoveryViewerFromSession(null);
  });

  it('CONTROL: still on the map, it opens the meetup', async () => {
    await render(onMap(PIN));
    await create();
    await answer(OK);
    await afterClosing();
    expect(mockPush.mock.calls).toEqual([['/meetup/m1']]);
    expect(alert).not.toHaveBeenCalled();
  });

  it('the map was left: nothing is opened', async () => {
    const view = await render(onMap(PIN));
    await create();
    await act(async () => { view.unmount(); });
    await answer(OK);
    await afterClosing();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('another screen is in front of the map: nothing is opened, and the sheet does not wait there for a second press', async () => {
    const onClose = jest.fn();
    await render(onMap(PIN, { onClose }));
    await create();
    front = false;
    await answer(OK);
    await afterClosing();
    expect(mockPush).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['goes to another screen', async () => { front = false; }],
    ['leaves the map', async (view: any) => { await act(async () => { view.unmount(); }); }],
  ])('the person %s while the sheet is closing: nothing is opened', async (_what, leave) => {
    const view = await render(onMap(PIN));
    await create();
    await answer(OK);
    await leave(view);
    await afterClosing();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it.each([
    ['the map was left', async (view: any) => { await act(async () => { view.unmount(); }); }],
    ['another screen is in front', async () => { front = false; }],
    ['the sheet was closed', async (view: any) => { await view.rerender(onMap(null)); }],
  ])('%s and it failed: the person is told which one and why, and no screen is opened', async (_what, leave) => {
    const view = await render(onMap(PIN));
    await act(async () => { fireEvent.changeText(screen.getByLabelText('Meeting title'), 'Swim'); });
    await create();
    await leave(view);
    await answer(REFUSED);
    await afterClosing();
    expect(alert.mock.calls).toEqual([['Meeting point not created', '\u201cSwim\u201d was not created. You are no longer on this trip']]);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('it failed while the person looks at the sheet: said there, and it can be tried again', async () => {
    await render(onMap(PIN));
    await create();
    await answer(REFUSED);
    expect(screen.getByText(REFUSED.message)).toBeTruthy();
    expect(alert).not.toHaveBeenCalled();
    await create();
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('no answer at all is not said to be a failure: it may have been created', async () => {
    const LOST = { ok: false, data: null, message: 'Network request failed', reason: 'no_answer' };
    const view = await render(onMap(PIN));
    await create();
    await answer(LOST);
    expect(screen.getByText('We don\u2019t know whether it was created. Look under Meetups before you try again.')).toBeTruthy(); expect(screen.getByRole('alert')).toBeTruthy(); // also for somebody who only hears the sheet
    await create();
    await act(async () => { view.unmount(); });
    await answer(LOST, 1);
    expect(alert.mock.calls).toEqual([['Meeting point not confirmed', 'We don\u2019t know whether \u201cDropped pin\u201d was created. Look under Meetups before you try again.']]);
  });

  it('somebody else is signed in by then: they are not told', async () => {
    const view = await render(onMap(PIN));
    await create();
    await act(async () => { view.unmount(); });
    setDiscoveryViewerFromSession('other');
    await answer(REFUSED);
    expect(alert).not.toHaveBeenCalled();
  });

  it('two presses at once make one meetup, and open it once', async () => {
    const onClose = jest.fn();
    await render(onMap(PIN, { onClose }));
    const button = screen.getByLabelText('Create the meeting point');
    await act(async () => { fireEvent.press(button); fireEvent.press(button); });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    await answer(OK);
    await afterClosing();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['closed and opened again', async (view: any, sheet: any) => { await view.rerender(onMap(null)); await view.rerender(sheet); }],
    ['on a new map', async (view: any, sheet: any) => { await act(async () => { view.unmount(); }); await render(sheet); }],
  ])('%s on the same spot before the answer: the second press waits for the first meetup and opens that one', async (_what, reopen) => {
    const onCreated = jest.fn();
    const view = await render(onMap(PIN, { onCreated }));
    await create();
    await reopen(view, onMap({ ...PIN } as MeetTarget, { onCreated }));
    await create();
    expect(mockCreate).toHaveBeenCalledTimes(1);
    await answer(OK);
    await afterClosing();
    expect(mockPush.mock.calls).toEqual([['/meetup/m1']]);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  const CREATED = (title: string) => ['Meeting point created', `\u201c${title}\u201d was created. You find it under Meetups.`];

  it.each([
    ['the map was left', async (view: any) => { await act(async () => { view.unmount(); }); }],
    ['another screen is in front', async () => { front = false; }],
    ['the sheet was closed', async (view: any) => { await view.rerender(onMap(null)); }],
  ])('%s and it was created: said once, and no screen is opened', async (_what, leave) => {
    const view = await render(onMap(PIN));
    await act(async () => { fireEvent.changeText(screen.getByLabelText('Meeting title'), 'Swim'); });
    await create();
    await leave(view);
    await answer(OK);
    await afterClosing();
    expect(alert.mock.calls).toEqual([CREATED('Swim')]);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('the person goes to another screen while the sheet is closing: said there', async () => {
    await render(onMap(PIN));
    await create();
    await answer(OK);
    front = false;
    await afterClosing();
    expect(alert.mock.calls).toEqual([CREATED('Dropped pin')]);
  });

  it('it was created for somebody who is not signed in any more: the next person is not told', async () => {
    const view = await render(onMap(PIN));
    await create();
    await act(async () => { view.unmount(); });
    setDiscoveryViewerFromSession('other');
    await answer(OK);
    expect(alert).not.toHaveBeenCalled();
  });

  it('closed, opened again, and created before the second press: that press opens the first meetup', async () => {
    const onCreated = jest.fn();
    const view = await render(onMap(PIN, { onCreated }));
    await create();
    await view.rerender(onMap(null));
    await view.rerender(onMap({ ...PIN } as MeetTarget, { onCreated }));
    await answer(OK);
    expect(alert.mock.calls).toEqual([CREATED('Dropped pin')]);
    expect(mockPush).not.toHaveBeenCalled();
    await create();
    await afterClosing();
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(mockPush.mock.calls).toEqual([['/meetup/m1']]);
    expect(alert).toHaveBeenCalledTimes(1);
  });

  // the meeting point kept from a press before can have been cancelled since.
  describe.each([
    ['the crew', { tripId: 't1' }, () => on('trip_stop', { id: 'trip:t1' }), 'Harbour steps', []],
    ['friends', {}, () => ({ ...PIN }) as MeetTarget, 'Dropped pin', [['/meetup/m2']]],
  ] as const)('the meeting point made a moment ago, for %s', (who, props, spot, title, opened) => {
    async function madeBefore() {
      const onCreated = jest.fn(); const onClose = jest.fn();
      const view = await render(onMap(spot(), props));
      await create();
      await view.rerender(onMap(null, props));
      await answer(OK);
      alert.mockClear();
      await view.rerender(onMap(spot(), { ...props, onCreated, onClose }));
      return { view, onCreated, onClose };
    }

    it.each([
      [{ ok: true, data: { id: 'm1', status: 'cancelled' } }, 'was cancelled'],
      [{ ok: false, data: null, message: 'Meetup not found or access denied', missing: true }, 'is not there any more'],
    ])('was cancelled or is gone: a new one is made, and the person reads both', async (now, what) => {
      const { onCreated, onClose } = await madeBefore();
      mockRead.mockResolvedValue(now);
      await create();
      expect(mockRead).toHaveBeenCalledWith('m1');
      expect(mockCreate).toHaveBeenCalledTimes(2);
      await answer({ ok: true, data: { id: 'm2' } }, 1);
      await afterClosing();
      expect(alert.mock.calls).toEqual([['New meeting point created', `The \u201c${title}\u201d you created here a moment ago ${what}, so a new one was created. You find it under Meetups.`]]);
      expect(onCreated.mock.calls).toEqual([[expect.objectContaining({ meetupId: 'm2' })]]);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(mockPush.mock.calls).toEqual(opened);
    });

    it('is still there: no second one is made, and the person sees that', async () => {
      const { onClose } = await madeBefore();
      await create();
      await afterClosing();
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(mockPush.mock.calls).toEqual(who === 'friends' ? [['/meetup/m1']] : []);
      expect(alert.mock.calls).toEqual(who === 'friends' ? [] : [['Already created', `You created \u201c${title}\u201d here a moment ago, so no second one was made. You find it under Meetups.`]]);
    });

    it('cannot be read: nothing is made, nothing is claimed, and it can be tried again', async () => {
      const { onClose, onCreated } = await madeBefore();
      mockRead.mockResolvedValueOnce({ ok: false, data: null, message: 'Network request failed', reason: 'no_answer' });
      await create();
      expect(screen.getByText(`You created \u201c${title}\u201d here a moment ago, and we could not check whether it is still there. Nothing new was created. Look under Meetups before you try again.`)).toBeTruthy();
      expect([mockCreate.mock.calls.length, onClose.mock.calls.length, onCreated.mock.calls.length]).toEqual([1, 0, 0]);
      await create();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('is looked at for somebody who is not signed in any more: nothing is made in the name of the next person', async () => {
      await madeBefore();
      let read!: (v: unknown) => void;
      mockRead.mockReturnValueOnce(new Promise((r) => { read = r; }));
      await create();
      setDiscoveryViewerFromSession('other');
      await act(async () => { read({ ok: true, data: { id: 'm1', status: 'cancelled' } }); });
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(alert).not.toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
    });
  });

  it('a pin at another spot has the same name and is another meeting point', async () => {
    const view = await render(onMap(PIN));
    await create();
    await view.rerender(onMap(null));
    await answer(OK);
    await view.rerender(onMap({ ...PIN, lat: 48.2 } as MeetTarget));
    await create();
    expect(mockCreate).toHaveBeenCalledTimes(2);
    expect(mockCreate.mock.calls[1][1]).not.toBe(mockCreate.mock.calls[0][1]);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('it is kept for two minutes only: later the same meeting point is a new one', async () => {
    const view = await render(onMap(PIN));
    await create();
    await view.rerender(onMap(null));
    await answer(OK);
    await view.rerender(onMap({ ...PIN } as MeetTarget));
    jest.setSystemTime(Date.now() + 2 * 60_000);
    await create();
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('once it was opened, the same meeting point can be made again', async () => {
    const view = await render(onMap(PIN));
    await create();
    await answer(OK);
    await afterClosing();
    await view.rerender(onMap(null));
    await view.rerender(onMap({ ...PIN } as MeetTarget));
    await create();
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('a request that is never answered does not keep the person from trying again', async () => {
    const view = await render(onMap(PIN));
    await create();
    await view.rerender(onMap(null));
    await view.rerender(onMap({ ...PIN } as MeetTarget));
    jest.setSystemTime(Date.now() + 60_000);
    await create();
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });

  it('the same after a failure: said once, on the sheet, and the next press asks again', async () => {
    const view = await render(onMap(PIN));
    await create();
    await view.rerender(onMap(null));
    await view.rerender(onMap({ ...PIN } as MeetTarget));
    await create();
    await answer(REFUSED);
    expect(screen.getByText(REFUSED.message)).toBeTruthy();
    expect(alert).not.toHaveBeenCalled();
    await create();
    expect(mockCreate).toHaveBeenCalledTimes(2);
  });
});

it('the map gives the sheet its current trip', () => {
  const map = readFileSync(join(__dirname, '../../../../app/map/index.tsx'), 'utf8');
  expect(map).toMatch(/<MeetHereSheet\s[^>]*\btripId=\{tripId\}/);
});
