/**
 * MeetupCreationSheet with the phone's own wheel: the hour that was turned to is shown, sent, and named when it could
 * not be saved.
 *
 * On the clock of a phone (phoneClock.ts): with Node's own clock this is right also when it is an hour off on a phone.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { phoneDate, turnWheel, wheelShows, type WheelProps } from '../../lib/__tests__/phoneClock.ts';

let mockWheel: WheelProps | null = null;
// NOTE: exhaustive; the real one draws the phone's own wheel. This one keeps what the field gave it.
jest.mock('@react-native-community/datetimepicker', () => ({ __esModule: true, default: (props: WheelProps) => { mockWheel = props; return null; } }));
// NOTE: the real module imports the Supabase client; these are all the sheet uses of it.
jest.mock('../../services/meetups.ts', () => ({ NO_ANSWER: 'no_answer', createMeetup: jest.fn(async () => ({ ok: true, data: { id: 'm1' } })), addTimeOption: jest.fn(async () => ({ ok: false, data: null })), getFrequentInvitees: jest.fn(async () => ({ ok: true, data: { invitees: [] } })) }));
// NOTE: the real module imports the Supabase client; these three readers are all the sheet uses.
jest.mock('../../services/friends.ts', () => ({ getMyFriends: jest.fn(async () => ({ ok: true, data: { friends: [] } })), getTripInvitableUsers: jest.fn(), getCircleInvitableUsers: jest.fn() }));
// NOTE: exhaustive; the picker opens its own native sheet and is not part of creating.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

import { addTimeOption, createMeetup } from '../../services/meetups.ts';
import { MeetupCreationSheet } from '../MeetupCreationSheet.tsx';

const RealDate = Date;
/** The first of June, always 14 years ahead: a day that has passed can not be chosen. */
const DAY = `${new Date().getFullYear() + 14}-06-01`;
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(DAY).getUTCDay()];
let zone = 'UTC';
let alert: jest.SpyInstance;
beforeEach(() => { alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); (createMeetup as jest.Mock).mockClear(); (addTimeOption as jest.Mock).mockClear(); });
afterEach(async () => { await cleanup(); alert.mockRestore(); globalThis.Date = RealDate; });
const press = (text: string) => act(async () => { fireEvent.press(screen.getByText(text)); });
const turn = (to: string) => act(async () => { turnWheel(mockWheel!, zone, to); });

// The field gives an hour as a Date of 1 January 2000. Turkey and Sri Lanka had another clock then than today, Vietnam did not.
describe.each(['Europe/Istanbul', 'Asia/Colombo', 'Asia/Ho_Chi_Minh'])('on a phone in %s', (place) => {
  beforeEach(async () => {
    zone = place; globalThis.Date = phoneDate(place);
    await render(<MeetupCreationSheet initialTitle="Dinner" onCreated={() => {}} onDismiss={() => {}} />);
  });

  it('a proposed hour is the one that was turned to', async () => {
    await act(async () => { fireEvent.press(screen.getByRole('switch', { name: 'Propose times' })); });
    await press('Pick a date'); await turn(DAY); await press('Done');
    await press('Pick a time (optional)'); await turn('19:30');
    expect(screen.getByText('07:30 PM')).toBeTruthy();
    expect(wheelShows(mockWheel!, zone).slice(11)).toBe('19:30');
    await press('Create Meetup');
    expect(addTimeOption).toHaveBeenCalledWith('m1', { proposedDate: DAY, proposedTime: '19:30', timeBlock: undefined });
    expect(alert.mock.calls[0][1]).toContain(`These times could not be saved: ${WEEKDAY}, Jun 1, 7:30 PM.`);
  });

  it('so is the hour of a meetup with one time', async () => {
    await press('Pick a date (optional)'); await turn(DAY); await press('Done');
    await press('Pick a time'); await turn('08:15'); await turn('08:45');
    expect(screen.getByText('08:45 AM')).toBeTruthy();
    await press('Create Meetup');
    expect(createMeetup).toHaveBeenCalledWith(expect.objectContaining({ startsAt: `${DAY}T08:45:00` }));
  });
});

it('opened for a day, the form starts on that day', async () => {
  zone = 'UTC'; globalThis.Date = phoneDate('UTC');
  await render(<MeetupCreationSheet initialTitle="Meetup" initialDate={DAY} onCreated={() => {}} onDismiss={() => {}} />);
  await press('Create Meetup');
  expect(createMeetup).toHaveBeenCalledWith(expect.objectContaining({ title: 'Meetup', approximateDate: DAY }));
});
