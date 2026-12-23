/** MeetupCreationSheet: a create that may have worked is not told as a failure, and a refusal keeps its reason. */
import React from 'react';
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
