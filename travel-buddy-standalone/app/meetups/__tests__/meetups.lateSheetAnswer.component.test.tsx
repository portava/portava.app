/** Meetups list: the late answer of a sheet that was closed does not close the one that is open now. */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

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
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentional stub, one signed-in person.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ configured: true, isAuthed: true, userId: 'u1' }) }));
// NOTE: intentional stub, chrome that is not under test.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => () => {}, NavBarFiller: () => null, NAV_BAR_FILLER_HEIGHT: 96 }));
// NOTE: intentional stub, chrome that is not under test.
jest.mock('../../../src/context/LayoverSessionContext', () => ({ LayoverSessionProvider: ({ children }: any) => children, useLayoverSessionContext: () => ({ session: null, airport: null, loading: false }) }));

import MeetupsScreen from '../index.tsx';
import { getMyMeetups } from '../../../src/services/meetups';
import { lateAnswerLeavesTheOpenSheet } from '../../../src/components/__tests__/lateMeetupAnswer.ts';

afterEach(cleanup);

it('the second sheet keeps its words, and the list is read again', async () => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<MeetupsScreen />);
  await act(async () => {});
  const before = jest.mocked(getMyMeetups).mock.calls.length;
  await lateAnswerLeavesTheOpenSheet(() => fireEvent.press(screen.getByText('Create')));
  expect(jest.mocked(getMyMeetups).mock.calls.length).toBe(before + 4); // both halves, after each of the two meetups
});
