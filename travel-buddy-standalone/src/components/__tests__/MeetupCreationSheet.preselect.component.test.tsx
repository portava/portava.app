/**
 * MeetupCreationSheet: whom the sheet selects by itself (CB149, CB150).
 *
 * It selected everybody the person usually invites, before the list of the trip was read, so it sent
 * people who are not on the trip and then said that they could not be invited.
 */
import React from 'react';
import { AccessibilityInfo, Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: the real module imports the Supabase client; these three calls are all the sheet makes of it.
jest.mock('../../services/meetups.ts', () => ({ createMeetup: jest.fn(), addTimeOption: jest.fn(), getFrequentInvitees: jest.fn() }));
// NOTE: the real module imports the Supabase client; these three readers are all the sheet uses.
jest.mock('../../services/friends.ts', () => ({ getMyFriends: jest.fn(), getTripInvitableUsers: jest.fn(), getCircleInvitableUsers: jest.fn() }));
// NOTE: exhaustive; the picker opens its own native sheet and is not part of inviting.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

import { createMeetup, getFrequentInvitees } from '../../services/meetups.ts';
import { getCircleInvitableUsers, getMyFriends, getTripInvitableUsers } from '../../services/friends.ts';
import { MeetupCreationSheet } from '../MeetupCreationSheet.tsx';

const mockCreate = createMeetup as jest.Mock;
const mockUsual = getFrequentInvitees as jest.Mock;
const mockTrip = getTripInvitableUsers as jest.Mock;
const mockCircle = getCircleInvitableUsers as jest.Mock;
const mockFriends = getMyFriends as jest.Mock;

const person = (id: string) => ({ id, name: id[0].toUpperCase() + id.slice(1), handle: id, avatarUrl: null });
const [ben, dana, fay, gil] = ['ben', 'dana', 'fay', 'gil'].map(person);
const usual = (...people: Array<ReturnType<typeof person>>) => ({ ok: true, data: { invitees: people.map((p) => ({ ...p, count: 3 })) } });
const group = (...people: Array<ReturnType<typeof person>>) => ({ ok: true, data: { groupMembers: people, otherFollowers: [fay, gil].filter((p) => !people.includes(p)) } });
const FAILED = { ok: false, data: null, message: 'Could not verify who is blocked. Please try again.' };
let alert: jest.SpyInstance;

beforeEach(() => {
  // The rows that stand in for the people while they are read ask the phone about motion; resetAllMocks takes its answer away.
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  jest.spyOn(AccessibilityInfo, 'addEventListener').mockReturnValue({ remove: () => {} } as never);
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockCreate.mockImplementation(async (p: { inviteeIds?: string[]; tripId?: string }) => ({
    // The server names whoever is not on the trip.
    ok: true, data: { id: 'm1', inviteErrors: [], ageIneligible: [], ineligible: p.tripId ? (p.inviteeIds ?? []).filter((id) => !['ben', 'dana', 'gil'].includes(id)) : [] },
  }));
  mockUsual.mockResolvedValue(usual(fay));
  mockTrip.mockResolvedValue(group(ben, dana));
  mockCircle.mockResolvedValue(group(ben));
  mockFriends.mockResolvedValue({ ok: true, data: { friends: [fay, gil] } });
});
afterEach(async () => { await cleanup(); alert.mockRestore(); jest.resetAllMocks(); });

const sheet = (scope: { tripId?: string; circleOwnerId?: string }) => <MeetupCreationSheet {...scope} initialTitle="Dinner" onDismiss={() => {}} />;
const press = (label: string) => act(async () => { fireEvent.press(screen.getByText(label)); });
/** Creates the meetup with the button that names this many people, and returns whom it asked the server to invite. */
async function created(count: number): Promise<string[]> {
  await press(count > 0 ? `Create & Invite ${count}` : 'Create Meetup');
  expect(mockCreate).toHaveBeenCalledTimes(1);
  return [...(mockCreate.mock.calls[0][0].inviteeIds ?? [])].sort();
}

it('does not invite, count or name somebody usually invited who is not on the trip', async () => {
  await render(sheet({ tripId: 't1' }));
  expect(await created(0)).toEqual([]);
  expect(alert).not.toHaveBeenCalled();
});

it.each([['trip', { tripId: 't1' }], ['circle', { circleOwnerId: 'cam' }]])(
  'selects who is in the %s and usually invited, and shows how many beside the closed section', async (_what, scope) => {
    mockUsual.mockResolvedValue(usual(fay, ben));
    await render(sheet(scope));
    expect(screen.getByText('1')).toBeTruthy();
    expect(screen.queryByText('Ben')).toBeNull(); // the section is still closed
    expect(await created(1)).toEqual(['ben']);
    expect(alert).not.toHaveBeenCalled();
  });

it('offers only the people of the trip', async () => {
  await render(sheet({ tripId: 't1' }));
  await press('Invite Trip members');
  expect(screen.getAllByText('Ben').length).toBeGreaterThan(0);
  for (const gone of ['Fay', 'Gil', 'Other friends', 'Usually invite']) expect(screen.queryByText(gone)).toBeNull();
  expect(await created(2)).toEqual(['ben', 'dana']);
});

it('selects nobody while the people of the trip are being read', async () => {
  mockUsual.mockResolvedValue(usual(ben));
  mockTrip.mockReturnValue(new Promise(() => {}));
  await render(sheet({ tripId: 't1' }));
  expect(await created(0)).toEqual([]);
});

it('selects nobody when the people of the trip could not be read, says so, and reads them again on request', async () => {
  mockUsual.mockResolvedValue(usual(ben));
  mockTrip.mockResolvedValueOnce(FAILED);
  await render(sheet({ tripId: 't1' }));
  expect(screen.getByText('Create Meetup')).toBeTruthy();
  await press('Invite Trip members');
  expect(screen.getByText("We couldn't load who you can invite. You can still create the meetup.")).toBeTruthy();
  await press('Try again');
  expect(await created(2)).toEqual(['ben', 'dana']);
});

it('creates the meetup with nobody selected when the server cannot say whom the person usually invites', async () => {
  mockUsual.mockResolvedValue(FAILED);
  await render(sheet({ tripId: 't1' }));
  expect(await created(0)).toEqual([]);
});

it('without a trip selects only friends, and leaves out whom the person deselected', async () => {
  mockUsual.mockResolvedValue(usual(fay, ben, gil)); // Ben is no friend: the server refuses him
  await render(sheet({}));
  expect(screen.getByText('Create & Invite 2')).toBeTruthy();
  await press('Invite Friends');
  await act(async () => { fireEvent.press(screen.getByLabelText('Remove Fay from invitees')); });
  expect(await created(1)).toEqual(['gil']);
});

it('on a change of trip drops who does not belong and keeps whom the person chose and who may still be invited', async () => {
  const view = await render(sheet({}));
  await press('Invite Friends');
  await press('Gil');
  expect(screen.getByText('Create & Invite 2')).toBeTruthy(); // Fay usually, Gil by choice
  await press('Invite Friends'); // closed again
  let answer: (v: unknown) => void = () => {};
  mockTrip.mockReturnValueOnce(new Promise((r) => { answer = r; })).mockResolvedValueOnce(group(ben));
  await view.rerender(sheet({ tripId: 't1' }));
  expect(screen.getByText('Create Meetup')).toBeTruthy(); // not known yet
  await act(async () => { answer(group(ben, gil)); });
  expect(screen.getByText('Create & Invite 1')).toBeTruthy();
  await view.rerender(sheet({ tripId: 't2' }));
  expect(screen.getByText('Create Meetup')).toBeTruthy();
  mockTrip.mockResolvedValueOnce(group(ben, gil));
  await view.rerender(sheet({ tripId: 't1' }));
  expect(await created(1)).toEqual(['gil']);
  expect(alert).not.toHaveBeenCalled();
});

it('ignores the late answer for the trip before', async () => {
  mockUsual.mockResolvedValue(usual(ben));
  let late: (v: unknown) => void = () => {};
  mockTrip.mockReturnValueOnce(new Promise((r) => { late = r; })).mockResolvedValueOnce(group(dana));
  const view = await render(sheet({ tripId: 't1' }));
  await view.rerender(sheet({ tripId: 't2' }));
  await act(async () => { late(group(ben)); });
  expect(await created(0)).toEqual([]);
});
