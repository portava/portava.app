/**
 * MeetupCreationSheet: a time that was not saved is told in an alert, and the meetup is made once.
 *
 * The sheet stayed open with a working Create button: the second press made and invited to a second meetup.
 * Three screens close the sheet as soon as the meetup exists, so there the text in the sheet was never seen.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: the real module imports the Supabase client; these are all the sheet uses of it.
jest.mock('../../services/meetups.ts', () => ({ NO_ANSWER: 'no_answer', createMeetup: jest.fn(), addTimeOption: jest.fn(), getFrequentInvitees: jest.fn(async () => ({ ok: true, data: { invitees: [] } })) }));
// NOTE: the real module imports the Supabase client; these three readers are all the sheet uses.
jest.mock('../../services/friends.ts', () => ({ getMyFriends: jest.fn(async () => ({ ok: true, data: { friends: [] } })), getTripInvitableUsers: jest.fn(), getCircleInvitableUsers: jest.fn() }));
// NOTE: exhaustive; the picker opens its own native sheet and is not part of creating.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));
/** The year of the June the times are in: always 14 years ahead, because a day that has passed is refused. */
const mockYear = new Date().getFullYear() + 14;
// NOTE: exhaustive; the real field opens the phone's own picker. A press on this one picks the next day of that June.
jest.mock('../DateTimePickerField', () => {
  const { Text } = jest.requireActual('react-native');
  let day = 0;
  return { DatePickerField: ({ mode, onChange }: { mode?: string; onChange: (d: Date) => void }) => (mode === 'time' ? null : <Text onPress={() => onChange(new Date(mockYear, 5, ++day))}>Pick</Text>) };
});

import { addTimeOption, createMeetup } from '../../services/meetups.ts';
import { MeetupCreationSheet } from '../MeetupCreationSheet.tsx';

const mockCreate = createMeetup as jest.Mock, mockTime = addTimeOption as jest.Mock;
const day = (n: number) => new Date(mockYear, 5, n).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
let alert: jest.SpyInstance;
beforeEach(() => { alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(async () => { await cleanup(); alert.mockRestore(); mockCreate.mockReset(); mockTime.mockReset(); });
const press = (el: ReturnType<typeof screen.getByText>) => act(async () => { fireEvent.press(el); });

/** Proposes two times (the first one in the evening), creates, and presses Create again if the parent left the sheet there. */
async function create(answers: Array<object | Error>, closes: boolean, meetup: object = {}) {
  mockCreate.mockResolvedValue({ ok: true, data: { id: 'm1', ...meetup } });
  for (const a of answers) { if (a instanceof Error) mockTime.mockRejectedValueOnce(a); else mockTime.mockResolvedValueOnce(a); }
  const onCreated = jest.fn(), onDismiss = jest.fn();
  function Parent() {
    const [open, setOpen] = React.useState(true);
    return open ? <MeetupCreationSheet initialTitle="Dinner" onCreated={(m) => { onCreated(m.id); if (closes) setOpen(false); }} onDismiss={() => { onDismiss(); if (closes) setOpen(false); }} /> : null;
  }
  await render(<Parent />);
  await press(screen.getByRole('switch', { name: 'Propose times' }));
  await press(screen.getByText('Pick'));
  await press(screen.getByText('Evening'));
  await press(screen.getByText('Add another time (1/5)'));
  await press(screen.getAllByText('Pick')[1]);
  await press(screen.getByText('Create Meetup'));
  if (!closes) await press(screen.getByText(/^(Create Meetup|Creating…)$/));
  expect([mockCreate.mock.calls.length, mockTime.mock.calls.length]).toEqual([1, 2]);
  expect(onCreated.mock.calls).toEqual([['m1']]);
  expect(onDismiss).toHaveBeenCalledTimes(1);
  const picked = mockTime.mock.calls.map((c) => Number(c[1].proposedDate.slice(-2)));
  return { said: alert.mock.calls.map((c) => [c[0], c[1]]), picked };
}

it.each([['closes the sheet', true], ['leaves the sheet there', false]])('makes one meetup and names the time that was not saved, where the screen %s', async (_what, closes) => {
  const { said, picked } = await create([{ ok: false, data: null, message: 'x' }, { ok: true, data: {} }], closes);
  expect(said).toEqual([['Not every time was saved', `Your meetup was created. These times could not be saved: ${day(picked[0])}, Evening. Open the meetup to check its times.`]]);
});

it('does not say that a time was not saved when nothing tells what became of it', async () => {
  const { said, picked } = await create([new Error('offline'), { ok: false, data: null, reason: 'no_answer' }], true);
  expect(said).toEqual([['Check the times', `Your meetup was created. We don\u2019t know whether these times were saved: ${day(picked[0])}, Evening; ${day(picked[1])}. Open the meetup to check its times.`]]);
});

it('tells the people and the times in one alert, and nothing when all was saved', async () => {
  const { said, picked } = await create([{ ok: true, data: {} }, { ok: false, data: null }], true, { inviteErrors: ['x'] });
  expect(said).toEqual([['Not everything was saved', `Your meetup was created, but no invitation was sent. Open the meetup to try again. These times could not be saved: ${day(picked[1])}. Open the meetup to check its times.`]]);
  await cleanup(); alert.mockClear(); mockCreate.mockClear(); mockTime.mockClear();
  expect((await create([{ ok: true, data: {} }, { ok: true, data: {} }], true)).said).toEqual([]);
});
