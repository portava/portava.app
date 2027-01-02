/**
 * MeetupCreationSheet: whom the server did not invite is said, by name and without the reason (CB98).
 *
 * The server left chosen people out and answered 201; the sheet closed as if everybody had been invited.
 */
import React from 'react';
import { Alert, Platform } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: the real module imports the Supabase client; these three calls are all the sheet makes of it.
jest.mock('../../services/meetups.ts', () => ({ createMeetup: jest.fn(), addTimeOption: jest.fn(), getFrequentInvitees: jest.fn() }));
// NOTE: the real module imports the Supabase client; these three readers are all the sheet uses.
jest.mock('../../services/friends.ts', () => ({ getMyFriends: jest.fn(), getTripInvitableUsers: jest.fn(), getCircleInvitableUsers: jest.fn() }));
// NOTE: exhaustive; the picker opens its own native sheet and is not part of inviting.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

import { createMeetup, getFrequentInvitees } from '../../services/meetups.ts';
import { getTripInvitableUsers } from '../../services/friends.ts';
import { MeetupCreationSheet } from '../MeetupCreationSheet.tsx';

const mockCreate = createMeetup as jest.Mock;
const person = (id: string, name: string | null) => ({ id, name, handle: id, avatarUrl: null });
const crew = [person('ben', 'Ben'), person('dana', 'Dana'), person('eli', null), person('fay', 'Fay')]; // Fay is on the trip too: only its people are invited (CB150)
let alert: jest.SpyInstance;

beforeEach(() => {
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  (getFrequentInvitees as jest.Mock).mockResolvedValue({ ok: true, data: { invitees: [{ ...person('fay', 'Fay'), count: 3 }] } });
  (getTripInvitableUsers as jest.Mock).mockResolvedValue({ ok: true, data: { groupMembers: crew, otherFollowers: [] } });
});
afterEach(async () => { await cleanup(); alert.mockRestore(); jest.clearAllMocks(); });

/** Opens the crew list, creates the meetup, and returns what the person is told. */
async function told(answer: Record<string, unknown>) {
  mockCreate.mockResolvedValue({ ok: true, data: { id: 'm1', ...answer } });
  const onCreated = jest.fn(), onDismiss = jest.fn();
  await render(<MeetupCreationSheet tripId="t1" initialTitle="Dinner" onCreated={onCreated} onDismiss={onDismiss} />);
  await act(async () => { fireEvent.press(screen.getByText('Invite Trip members')); });
  await act(async () => { fireEvent.press(screen.getByText('Create & Invite 4')); });
  expect(mockCreate.mock.calls[0][0].inviteeIds.sort()).toEqual(['ben', 'dana', 'eli', 'fay']);
  expect(onCreated).toHaveBeenCalledTimes(1);
  expect(onDismiss).toHaveBeenCalledTimes(1);
  return alert.mock.calls.map((c) => c[1]);
}

it('names everybody left out in one list, whichever of the server\'s lists they are on', async () => {
  const said = await told({ inviteErrors: [], ineligible: ['dana', 'fay'], ageIneligible: ['eli'] });
  expect(said).toEqual(['Your meetup was created, but Dana, Fay and @eli could not be invited to it.']);
});

it('gives the same sentence for an age limit as for anything else, and no reason', async () => {
  const age = await told({ inviteErrors: [], ineligible: [], ageIneligible: ['dana'] });
  await cleanup(); alert.mockClear(); mockCreate.mockClear();
  const other = await told({ inviteErrors: [], ineligible: ['dana'], ageIneligible: [] });
  expect(age).toEqual(['Your meetup was created, but Dana could not be invited to it.']);
  expect(other).toEqual(age);
});

it('says that no invitation was sent when the check failed, without the server\'s own words', async () => {
  const said = await told({ inviteErrors: ['duplicate key value violates unique constraint'], ineligible: [], ageIneligible: [] });
  expect(said).toEqual(['Your meetup was created, but no invitation was sent. Open the meetup to try again.']);
});

it.each([['everybody was invited', { inviteErrors: [], ineligible: [], ageIneligible: [] }], ['an older server does not say', {}]])(
  'is quiet when %s', async (_when, answer) => { expect(await told(answer)).toEqual([]); });

it('is told on web too, where Alert.alert is an empty function', async () => {
  const os = jest.replaceProperty(Platform, 'OS', 'web');
  const real = window.alert;
  const says = jest.fn();
  Object.assign(window, { alert: says });
  try {
    expect(await told({ inviteErrors: [], ineligible: ['dana'], ageIneligible: [] })).toEqual([]);
    expect(says.mock.calls).toEqual([['Not everyone was invited\nYour meetup was created, but Dana could not be invited to it.']]);
  } finally { Object.assign(window, { alert: real }); os.restore(); }
});
