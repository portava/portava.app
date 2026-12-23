/** MeetupCreationSheet: a create that may have worked is not told as a failure, and a refusal keeps its reason. */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: the real module imports the Supabase client; these are all the sheet uses of it.
jest.mock('../../services/meetups.ts', () => ({ NO_ANSWER: 'no_answer', createMeetup: jest.fn(), addTimeOption: jest.fn(), getFrequentInvitees: jest.fn(async () => ({ ok: true, data: { invitees: [] } })) }));
// NOTE: the real module imports the Supabase client; these three readers are all the sheet uses.
jest.mock('../../services/friends.ts', () => ({ getMyFriends: jest.fn(async () => ({ ok: true, data: { friends: [] } })), getTripInvitableUsers: jest.fn(), getCircleInvitableUsers: jest.fn() }));
// NOTE: exhaustive; the picker opens its own native sheet and is not part of creating.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

import { createMeetup } from '../../services/meetups.ts';
import { MeetupCreationSheet } from '../MeetupCreationSheet.tsx';

afterEach(cleanup);

it.each([
  ['no answer', { reason: 'no_answer', message: 'Network request failed' }, 'We don\u2019t know whether it was created. Look under Meetups before you try again.'],
  ['a refusal', { message: 'Must be circle member to create a circle meetup' }, 'Must be circle member to create a circle meetup'],
])('%s: the sheet stays open and says what is known', async (_what, answer, said) => {
  (createMeetup as jest.Mock).mockResolvedValue({ ok: false, data: null, ...answer });
  const onCreated = jest.fn(), onDismiss = jest.fn();
  await render(<MeetupCreationSheet initialTitle="Dinner" onCreated={onCreated} onDismiss={onDismiss} />);
  await act(async () => { fireEvent.press(screen.getByText('Create Meetup')); });
  expect(screen.getByText(said)).toBeTruthy();
  expect(onCreated).not.toHaveBeenCalled();
  expect(onDismiss).not.toHaveBeenCalled();
});

describe('closed while it is being created', () => {
  const ALREADY = 'You closed this while \u201cDinner\u201d was being created, but it exists now. You find it under Meetups and can cancel it there.';
  it.each([
    ['it was created', { ok: true, data: { id: 'm1' } }, [['The meetup was created', ALREADY]]],
    ['nobody knows', { ok: false, data: null, reason: 'no_answer' }, [['Meetup not confirmed', 'You closed this while it was being created, and we don\u2019t know whether \u201cDinner\u201d was created. Look under Meetups.']]],
    ['it was refused', { ok: false, data: null, message: 'No' }, []],
  ])('%s: that is said, unless it is as the person wants it', async (_what, answer, said) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    let give!: (value: unknown) => void;
    (createMeetup as jest.Mock).mockReturnValue(new Promise((done) => { give = done; }));
    const onCreated = jest.fn(), onDismiss = jest.fn();
    // As every screen shows it: only as long as it is open.
    function Screen() { const [open, setOpen] = React.useState(true); return open ? <MeetupCreationSheet initialTitle="Dinner" onCreated={onCreated} onDismiss={() => { onDismiss(); setOpen(false); }} /> : null; }
    await render(<Screen />);
    await act(async () => { fireEvent.press(screen.getByText('Create Meetup')); });
    await act(async () => { fireEvent.press(screen.getByLabelText('Close meetup creator')); });
    await act(async () => { give(answer); });
    expect(alert.mock.calls).toEqual(said);
    expect(onCreated.mock.calls).toEqual(answer.ok ? [[{ id: 'm1' }, true]] : []);
    expect(onDismiss).toHaveBeenCalledTimes(1); // a sheet opened since is not closed by the late answer
    alert.mockRestore();
  });

  it('CONTROL: left open, it closes by itself and says nothing', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    (createMeetup as jest.Mock).mockResolvedValue({ ok: true, data: { id: 'm1' } });
    const onCreated = jest.fn(), onDismiss = jest.fn();
    await render(<MeetupCreationSheet initialTitle="Dinner" onCreated={onCreated} onDismiss={onDismiss} />);
    await act(async () => { fireEvent.press(screen.getByText('Create Meetup')); });
    expect([onCreated.mock.calls, onDismiss.mock.calls.length, alert.mock.calls]).toEqual([[[{ id: 'm1' }, false]], 1, []]);
    alert.mockRestore();
  });
});
