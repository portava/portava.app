/** The age limit and the number of places of an event and a meetup, from the field to the server. "18+" was once saved as no limit. */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — a native module; the sheets read only this list.
jest.mock('expo-image-picker', () => ({ MediaTypeOptions: { Images: 'Images', Videos: 'Videos', All: 'All' } }));
jest.mock('../../services/media.ts', () => ({ ...jest.requireActual('../../services/media.ts'), uploadMedia: jest.fn() }));
jest.mock('../../services/events.ts', () => ({ ...jest.requireActual('../../services/events.ts'), createEvent: jest.fn(), updateEvent: jest.fn() }));
// NOTE: intentionally exhaustive — the provider reads the API; the sheet asks only isEnabled.
jest.mock('../../context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => false }) }));
// NOTE: intentionally exhaustive — sheets with tests of their own that need native modules.
jest.mock('../ui/MediaSourceSheet.tsx', () => ({ MediaSourceSheet: () => null }));
jest.mock('../visuals/GeneratedHeaderPicker.tsx', () => ({ GeneratedHeaderPicker: () => null }));
jest.mock('../selectors/GlobalCalendarPicker.tsx', () => ({ GlobalCalendarPicker: () => null }));
jest.mock('../selectors/GlobalTimePicker.tsx', () => ({ GlobalTimePicker: () => null }));
// NOTE: intentionally exhaustive — see above.
jest.mock('../selectors/GlobalPlacePicker.tsx', () => ({ GlobalPlacePicker: () => null }));
// NOTE: intentionally exhaustive — see above.
jest.mock('../ui/VideoThumbnail.tsx', () => ({ VideoThumbnail: () => null }));
jest.mock('../ui/KeyboardSafeView.tsx', () => ({
  KeyboardSafeScrollView: ({ children }: React.PropsWithChildren) => require('react').createElement(jest.requireActual('react-native').View, null, children),
}));
jest.mock('../../services/meetups.ts', () => ({ ...jest.requireActual('../../services/meetups.ts'), createMeetup: jest.fn(), addTimeOption: jest.fn(), getFrequentInvitees: jest.fn() }));
jest.mock('../../services/friends.ts', () => ({ ...jest.requireActual('../../services/friends.ts'), getMyFriends: jest.fn(), getTripInvitableUsers: jest.fn(), getCircleInvitableUsers: jest.fn() }));

import { createEvent, updateEvent } from '../../services/events.ts';
import { getMyFriends, getTripInvitableUsers } from '../../services/friends.ts';
import { createMeetup, getFrequentInvitees } from '../../services/meetups.ts';
import { EventComposerSheet } from '../EventComposerSheet.tsx';
import { MeetupCreationSheet } from '../MeetupCreationSheet.tsx';

const mocked = (f: unknown) => f as jest.Mock;
const press = (text: string) => act(async () => { fireEvent.press(screen.getAllByText(text).at(-1)!); });
const type = (field: string, text: string) => fireEvent.changeText(screen.getByPlaceholderText(field), text);

beforeEach(() => {
  jest.clearAllMocks();
  mocked(createEvent).mockResolvedValue({ ok: true, data: { id: 'e' } });
  mocked(updateEvent).mockImplementation(async (id: string) => ({ ok: true, data: { id } }));
  mocked(createMeetup).mockResolvedValue({ ok: true, data: { id: 'm', inviteErrors: [], ineligible: [], ageIneligible: [] } });
  for (const read of [getFrequentInvitees, getMyFriends, getTripInvitableUsers]) mocked(read).mockResolvedValue({ ok: true, data: { invitees: [], groupMembers: [], otherFollowers: [] } });
});
afterEach(cleanup);

it('a new event keeps its limits, and one that cannot be read is told before the review', async () => {
  await render(<EventComposerSheet onDismiss={() => {}} onCreated={() => {}} />);
  await type('e.g. Sunset hike at Mount Batang', 'Wine tasting');
  await press('Next'); await press('Next');
  await type('Min age', '18+');
  await type('Leave blank for unlimited', '20 pp');
  await press('Next');
  expect(screen.getByText('Max attendees: enter a number such as 20.')).toBeOnTheScreen();
  await type('Leave blank for unlimited', '1.000');
  await press('Next');
  expect(screen.getByText('Max 1000 attendees')).toBeOnTheScreen();
  await press('Publish event');
  expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({ ageMin: 18, maxAttendees: 1000 }));
});

it('an event for people of 21 and over is changed to 18+, not to everybody', async () => {
  const event = { id: 'ev-1', title: 'Wine', state: 'open', visibility: 'public', startsAt: '2030-06-07T20:00:00.000Z', chatEnabled: true, waitlistEnabled: true, priceType: 'free', ageMin: 21, maxAttendees: 30 };
  await render(<EventComposerSheet onDismiss={() => {}} onCreated={() => {}} onUpdated={() => {}} initialEvent={event as never} />);
  await press('Next'); await press('Next');
  await fireEvent.changeText(screen.getByDisplayValue('21'), '18+');
  await press('Next'); await press('Save changes');
  expect(mocked(updateEvent).mock.calls).toEqual([['ev-1', { ageMin: 18 }]]);
});

it('a meetup for 18+ to 35 has both limits, and an age that cannot be read creates none', async () => {
  await render(<MeetupCreationSheet initialTitle="Dinner" onCreated={() => {}} onDismiss={() => {}} />);
  await press('Age Limit');
  await act(async () => { fireEvent.press(screen.getByLabelText('Enable age restriction')); });
  await type('e.g. 18', '18+');
  await type('e.g. 35', '35y');
  const create = [screen.getAllByText(/^Create/).at(-1)!.props.children].flat().join('');
  await press(create);
  expect(createMeetup).not.toHaveBeenCalled();
  expect(screen.getByText('Max age: enter a number such as 20.')).toBeOnTheScreen();
  await type('e.g. 35', '35');
  await press(create);
  expect(createMeetup).toHaveBeenCalledWith(expect.objectContaining({ ageLimitEnabled: true, minAge: 18, maxAge: 35 }));
});
