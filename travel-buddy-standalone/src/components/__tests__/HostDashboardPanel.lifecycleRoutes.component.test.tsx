/**
 * HostDashboardPanel — lifecycle actions go through their own routes
 * (PLAT-F26, PLAT-F28):
 *   - "Mark as completed" calls POST /events/:id/complete (attendance trust,
 *     stamps, review prompts), not PATCH { state };
 *   - there is no "Mark as started" button — PATCH cannot write `started` (the
 *     server refuses it by name); the panel says how an event starts instead;
 *   - the Attendance and Co-hosts tabs mount their panels.
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, fireEvent, act, waitFor } from '@testing-library/react-native';

const mockApi = { reviewJoinRequest: jest.fn(), assignEventRole: jest.fn(), getEventWaitlist: jest.fn(), completeEvent: jest.fn(), updateEvent: jest.fn(), getJoinRequests: jest.fn() };
jest.mock('../../services/events.ts', () => ({
  ...jest.requireActual('../../services/events.ts'),
  completeEvent: (...a: any[]) => mockApi.completeEvent(...a),
  reviewJoinRequest: (...a: any[]) => mockApi.reviewJoinRequest(...a),
  assignEventRole: (...a: any[]) => mockApi.assignEventRole(...a),
  getEventWaitlist: (...a: any[]) => mockApi.getEventWaitlist(...a),
  updateEvent: (...a: any[]) => mockApi.updateEvent(...a),
  getJoinRequests: (...a: any[]) => mockApi.getJoinRequests(...a),
}));

// NOTE: intentional stubs — markers; each panel's behaviour is pinned in src/components/events/__tests__.
jest.mock('../events/EventAttendancePanel.tsx', () => {
  const { Text } = require('react-native');
  return { EventAttendancePanel: () => <Text>marker:attendance</Text> };
});
// NOTE: intentional stub — marker.
jest.mock('../events/EventCohostsPanel.tsx', () => {
  const { Text } = require('react-native');
  return { EventCohostsPanel: () => <Text>marker:cohosts</Text> };
});
// NOTE: intentional stub — marker.
jest.mock('../events/EventCancelControl.tsx', () => {
  const { Text } = require('react-native');
  return { EventCancelControl: () => <Text>marker:cancel</Text> };
});
// NOTE: intentional stub — not under test here.
jest.mock('../events/GenerateHeaderSheet.tsx', () => ({ GenerateHeaderSheet: () => null }));

import { HostDashboardPanel } from '../HostDashboardPanel.tsx';

const baseEvent: any = {
  id: 'ev-1', state: 'started', rsvpClosed: false, coverUrl: null, goingAttendees: [],
  isHost: true, myRole: 'host', hostId: 'host',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockApi.getJoinRequests.mockResolvedValue({ ok: true, data: { requests: [] } });
});
afterEach(async () => { await act(async () => {}); });

test('Mark as completed calls the complete route, not PATCH', async () => {
  mockApi.completeEvent.mockResolvedValue({ ok: true, data: { ok: true, eventId: 'ev-1', state: 'completed' } });
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
    const yes = (buttons ?? []).find((b) => b.text === 'Yes');
    yes?.onPress?.();
  });
  const onRefresh = jest.fn();
  const view = await render(<HostDashboardPanel event={baseEvent} onDismiss={jest.fn()} onRefresh={onRefresh} />);
  await act(async () => { fireEvent.press(view.getByText('Controls')); });
  await act(async () => { fireEvent.press(view.getByText('Mark as completed')); });
  await waitFor(() => expect(mockApi.completeEvent).toHaveBeenCalledWith('ev-1'));
  expect(mockApi.updateEvent).not.toHaveBeenCalled();
  await waitFor(() => expect(onRefresh).toHaveBeenCalled());
  expect(view.getByText('marker:cancel')).toBeTruthy();
  alertSpy.mockRestore();
});

test('an open event has no "Mark as started"; the panel says how an event starts', async () => {
  const view = await render(<HostDashboardPanel event={{ ...baseEvent, state: 'open' }} onDismiss={jest.fn()} onRefresh={jest.fn()} />);
  await act(async () => { fireEvent.press(view.getByText('Controls')); });
  expect(view.queryByText('Mark as started')).toBeNull();
  expect(view.getByTestId('host-start-note')).toBeTruthy();
});

test('Attendance and Co-hosts tabs mount their panels', async () => {
  const view = await render(<HostDashboardPanel event={baseEvent} onDismiss={jest.fn()} onRefresh={jest.fn()} />);
  await act(async () => { fireEvent.press(view.getByText('Attendance')); });
  expect(view.getByText('marker:attendance')).toBeTruthy();
  await act(async () => { fireEvent.press(view.getByText('Co-hosts')); });
  expect(view.getByText('marker:cohosts')).toBeTruthy();
});

const attendee = { id: 'guest', displayName: 'Ari', handle: 'ari', avatarUrl: null };
const attendeeEvent = { ...baseEvent, goingAttendees: [attendee, { ...attendee, id: 'host', displayName: 'Owner' }] };

test('exposes the event tabs, member-specific role actions, waitlist and close separately', async () => {
  const onRefresh = jest.fn();
  const onDismiss = jest.fn();
  mockApi.getEventWaitlist.mockResolvedValue({ ok: true, data: { waitlist: [{ userId: 'waiter', position: 1, user: { handle: 'Lou' } }] } });
  const view = await render(<HostDashboardPanel event={attendeeEvent} onRefresh={onRefresh} onDismiss={onDismiss} />);
  const button = (name: string) => view.getByRole('button', {name});
  expect(view.getByRole('tab', {name: 'Requests', selected: true})).toBeTruthy();
  await fireEvent.press(view.getByRole('tab', {name: 'Attendees', selected: false}));
  expect(view.getByRole('tab', {name: 'Attendees', selected: true})).toBeTruthy();
  expect(button('Make Ari a co-host')).toBeTruthy();
  expect(button('Make Ari a moderator')).toBeTruthy();
  expect(button('Ban Ari from this event')).toBeTruthy();
  expect(view.queryByRole('button', {name: /Owner/})).toBeNull();
  await fireEvent.press(view.getByRole('tab', {name: 'Waitlist'}));
  expect(await view.findByRole('button', {name: 'Ban @Lou from this event'})).toBeTruthy();
  await fireEvent.press(button('Close host dashboard'));
  expect(onDismiss).toHaveBeenCalledTimes(1);
  expect(mockApi.assignEventRole).not.toHaveBeenCalled();
});

test('a role change retires a pending confirmation even when a co-host keeps the panel', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const props = { onDismiss: jest.fn(), onRefresh: jest.fn() };
  try {
    const view = await render(<HostDashboardPanel event={attendeeEvent} {...props} />);
    await fireEvent.press(view.getByText('Attendees'));
    await fireEvent.press(view.getByRole('button', {name: 'Ban Ari from this event'}));
    const confirm = alert.mock.lastCall?.[2]?.find(b => b.style === 'destructive')?.onPress;
    expect(confirm).toBeDefined();
    await view.rerender(<HostDashboardPanel event={{...attendeeEvent, isHost:false, myRole:'co_host'}} {...props} />);
    await act(async () => { await confirm!(); });
    await fireEvent.press(view.getByText('Attendees'));
    expect(view.queryByRole('button', {name: /Ari/})).toBeNull();
    expect(mockApi.assignEventRole).not.toHaveBeenCalled();
    expect(props.onRefresh).not.toHaveBeenCalled();
  } finally { alert.mockRestore(); }
});

test('requires the returned role and target to match before confirming promotion', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const onRefresh = jest.fn();
  try {
    mockApi.assignEventRole.mockResolvedValueOnce({ok:true,data:{ok:true,userId:'other',role:'co_host'}})
      .mockResolvedValueOnce({ok:true,data:{ok:true,userId:'guest',role:'moderator'}});
    const view = await render(<HostDashboardPanel event={attendeeEvent} onRefresh={onRefresh} onDismiss={jest.fn()} />);
    await fireEvent.press(view.getByText('Attendees'));
    await fireEvent.press(view.getByRole('button',{name:'Make Ari a co-host'}));
    expect(onRefresh).not.toHaveBeenCalled();
    expect(alert.mock.lastCall?.[0]).toBe('Role change not confirmed');
    await fireEvent.press(view.getByRole('button',{name:'Make Ari a moderator'}));
    expect(mockApi.assignEventRole.mock.calls).toEqual([['ev-1','guest','co_host'],['ev-1','guest','moderator']]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  } finally { alert.mockRestore(); }
});

test('keeps an unconfirmed request, suppresses duplicate decisions and refreshes only after approval', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const onRefresh = jest.fn();
  try {
    mockApi.getJoinRequests.mockResolvedValueOnce({ok:true,data:{requests:[{id:'r', userId:'guest', user:attendee}]}});
    let reply!: (r: object) => void;
    mockApi.reviewJoinRequest.mockResolvedValueOnce({ok:true,data:{ok:true,action:'approve'}})
      .mockImplementationOnce(()=>new Promise(done=>{reply=done;}));
    const view = await render(<HostDashboardPanel event={baseEvent} onRefresh={onRefresh} onDismiss={jest.fn()} />);
    const approve = () => view.getByRole('button',{name:'Approve request from Ari'});
    const deny = () => view.getByRole('button',{name:'Deny request from Ari'});
    await fireEvent.press(deny());
    expect(onRefresh).not.toHaveBeenCalled();
    expect(alert.mock.lastCall?.[0]).toBe('Decision not confirmed');
    const button = approve();
    await act(async () => { void fireEvent.press(button); void fireEvent.press(button); });
    expect(approve()).toBeDisabled();
    expect(deny()).toBeDisabled();
    expect(onRefresh).not.toHaveBeenCalled();
    await act(async () => { reply({ok:true,data:{ok:true,eventId:'ev-1',userId:'guest',action:'approve'}}); });
    expect(mockApi.reviewJoinRequest.mock.calls).toEqual([['ev-1','guest','deny'],['ev-1','guest','approve']]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(view.getByText('No pending requests')).toBeTruthy();
  } finally { alert.mockRestore(); }
});

test('shows unavailable lists with a read-only retry instead of claiming they are empty', async () => {
  mockApi.getJoinRequests.mockResolvedValueOnce({ok:false});
  mockApi.getEventWaitlist.mockResolvedValueOnce({ok:true,data:{}}).mockResolvedValueOnce({ok:true,data:{waitlist:[]}});
  const view = await render(<HostDashboardPanel event={baseEvent} onRefresh={jest.fn()} onDismiss={jest.fn()} />);
  expect(view.queryByText('No pending requests')).toBeNull();
  await fireEvent.press(view.getByRole('button', {name:'Retry join requests'}));
  expect(view.getByText('No pending requests')).toBeTruthy();
  await fireEvent.press(view.getByText('Waitlist'));
  expect(view.queryByText('Waitlist is empty')).toBeNull();
  await fireEvent.press(view.getByRole('button', {name:'Retry waitlist'}));
  expect(view.getByText('Waitlist is empty')).toBeTruthy();
  expect(mockApi.reviewJoinRequest).not.toHaveBeenCalled();
  expect(mockApi.assignEventRole).not.toHaveBeenCalled();
});

test('a delayed waitlist response cannot bring back a removed traveler', async () => {
  let reply!: (r: object) => void;
  mockApi.getEventWaitlist.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }))
    .mockResolvedValueOnce({ok:true,data:{waitlist:[]}});
  const view = await render(<HostDashboardPanel event={baseEvent} onRefresh={jest.fn()} onDismiss={jest.fn()} />);
  await fireEvent.press(view.getByText('Waitlist'));
  await fireEvent.press(view.getByText('Attendees'));
  await fireEvent.press(view.getByText('Waitlist'));
  await act(async () => { reply({ok:true,data:{waitlist:[{userId:'old',user:{handle:'Old guest'}}]}}); });
  expect(view.getByText('Waitlist is empty')).toBeTruthy();
  expect(view.queryByText('Old guest')).toBeNull();
  expect(mockApi.getEventWaitlist).toHaveBeenCalledTimes(2);
});

test('a confirmed waitlist ban removes only that row and an interrupted decision never replays', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const onRefresh = jest.fn();
  try {
    const waitlist = ['one','two'].map((userId,index)=>({userId,position:index+1,user:null}));
    mockApi.getEventWaitlist.mockResolvedValueOnce({ok:true,data:{waitlist}});
    mockApi.assignEventRole.mockResolvedValueOnce({ok:true,data:{ok:true,userId:'two',role:'banned'}})
      .mockRejectedValueOnce(new Error('lost'));
    const view = await render(<HostDashboardPanel event={baseEvent} onRefresh={onRefresh} onDismiss={jest.fn()} />);
    await fireEvent.press(view.getByText('Waitlist'));
    async function confirmBan(index: number) {
      await fireEvent.press(view.getByRole('button', {name: `Ban Traveler ${index} from this event`}));
      const confirm = alert.mock.lastCall?.[2]?.find(b => b.style === 'destructive')?.onPress;
      expect(confirm).toBeDefined();
      await act(async () => { await confirm!(); });
    }
    await confirmBan(2);
    expect(view.queryByRole('button',{name:/Ban Traveler 2/})).toBeNull();
    await confirmBan(1);
    expect(alert.mock.lastCall?.[0]).toBe('Role change not confirmed');
    expect(mockApi.assignEventRole.mock.calls).toEqual([['ev-1','two','banned'],['ev-1','one','banned']]);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  } finally { alert.mockRestore(); }
});
