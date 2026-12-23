/** Trip Detail: the late answer of a meetup sheet that was closed does not close the one that is open now. */
import React from 'react';
import { Alert, Text } from 'react-native';
import { cleanup, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: the real module imports the Supabase client; these are all that the screen and the sheet use of it.
jest.mock('../../../src/services/meetups', () => ({
  NO_ANSWER: 'no_answer', createMeetup: jest.fn(), addTimeOption: jest.fn(), getMyMeetups: jest.fn(async () => ({ ok: true, data: { meetups: [] } })),
  getFrequentInvitees: jest.fn(async () => ({ ok: true, data: { invitees: [] } })),
}));
// NOTE: the real module imports the Supabase client; these are all that the screen and the sheet use of it.
jest.mock('../../../src/services/friends', () => {
  const nobody = jest.fn(async () => ({ ok: true, data: { friends: [], groupMembers: [] } }));
  return { getMyFriends: nobody, getTripInvitableUsers: nobody, getCircleInvitableUsers: nobody, sendTripInvite: jest.fn() };
});
// NOTE: exhaustive; the picker opens its own native sheet and is not part of creating.
jest.mock('../../../src/components/selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));

import { fetchTripReadiness, loadTripDetail, reloadTrip } from './timing/tripDetailFixture.tsx';
import { lateAnswerLeavesTheOpenSheet } from '../../../src/components/__tests__/lateMeetupAnswer.ts';

let TripDetail: React.ComponentType;
beforeAll(() => { TripDetail = loadTripDetail(); }, 120_000); // the largest screen of the app
afterEach(cleanup);

it('the second sheet keeps its words', async () => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  fetchTripReadiness.mockResolvedValue({ state: 'off' });
  reloadTrip.mockResolvedValue(undefined);
  // The fixture draws neither of these. Here the sheet is the real one, and two presses stand in for "Plan meetup this day" on two days.
  Object.assign(jest.requireMock('../../../src/components/MeetupCreationSheet'), jest.requireActual('../../../src/components/MeetupCreationSheet'));
  Object.assign(jest.requireMock('../../../src/components/TripAvailabilitySection'), {
    TripAvailabilitySection: ({ onPlanMeetup }: { onPlanMeetup: (day: string) => void }) =>
      ['first', 'second'].map((day) => <Text key={day} onPress={() => onPlanMeetup(day)}>{`plan ${day}`}</Text>),
  });
  await render(<TripDetail />);
  await screen.findByText('plan first');
  await lateAnswerLeavesTheOpenSheet((day) => fireEvent.press(screen.getByText(`plan ${day}`)));
});
