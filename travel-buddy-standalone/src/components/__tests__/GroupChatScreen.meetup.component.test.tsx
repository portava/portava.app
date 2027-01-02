/**
 * Trip chat (app/trip/chat.tsx, where a layover's "Ask locals" leads): a meetup
 * proposed or confirmed there is drawn as the card of the direct chat. It used to
 * read "This message can't be shown in this version of Portava.".
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { GroupChatScreen } from '../GroupChatScreen.tsx';
import { getMeetup } from '../../services/meetups.ts';

const mockMessages: Record<string, unknown>[] = [];
// NOTE: intentionally exhaustive — a trip thread with the messages of each case; the hook's transport has its own suite.
jest.mock('../../hooks/useGroupChat', () => ({
  useGroupChat: () => ({
    state: 'active', thread: { id: 'thread-1', title: null, memberAccess: 'member' },
    messages: mockMessages, sending: false, errorMessage: null, typingUserIds: [],
    reload: jest.fn(), send: jest.fn(), retrySend: jest.fn(), notifyTyping: jest.fn(), edit: jest.fn(),
    remove: jest.fn(), loadMore: jest.fn(),
  }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the viewer is all the screen and the card read.
jest.mock('../../context/SessionContext', () => ({ useSession: () => ({ userId: 'viewer', isAuthed: true, sessionRevision: 1 }) }));
jest.mock('../../services/friends', () => ({
  ...jest.requireActual('../../services/friends'),
  getTripMembers: jest.fn().mockResolvedValue({ ok: false }),
}));
jest.mock('../../services/meetups.ts', () => ({ ...jest.requireActual('../../services/meetups.ts'), getMeetup: jest.fn() }));

const mockGet = getMeetup as jest.Mock;
const stored = (status: string) => ({ ok: true, data: {
  id: 'm1', title: 'Dinner', status, locationName: null, startsAt: '2031-05-10T19:00:00+00:00', approximateDate: null, timeOptions: [], goingAttendees: [],
  totalGoing: 0, counts: { going: 0, maybe: 0, declined: 0, pending: 0 }, myRsvp: null, creator: null,
} });
const UNSUPPORTED = /can’t be shown in this version/;

async function chat(message: Record<string, unknown>) {
  mockMessages.push({ id: 'msg', senderId: 'other', createdAt: '2026-01-05T15:00:00Z', msgType: 'system', deleted: false,
    body: JSON.stringify({ meetupId: 'm1', title: 'Dinner' }), ...message });
  await render(<GroupChatScreen type="trip" id="trip-1" />);
  await act(async () => {});
  expect(screen.queryByText(UNSUPPORTED)).toBeNull();
}

beforeEach(() => { mockMessages.length = 0; mockGet.mockReset(); });

it.each([['meetup', 'active', 'Voting in progress'], ['meetup_confirmed', 'confirmed', 'Confirmed']])(
  'a %s message is the card, with its answers, and opens the meetup', async (subtype, status, label) => {
    const push = jest.spyOn(router, 'push').mockImplementation(() => {});
    mockGet.mockResolvedValue(stored(status));
    await chat({ subtype });
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Going' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Dinner' }));
    expect(push).toHaveBeenCalledWith('/meetup/m1');
    push.mockRestore();
  });

const body = 'The meetup “Dinner” was cancelled.';
const card = { kind: 'meetup_card', state: 'live', objectType: 'MEETUP', objectId: 'm1', status: 'cancelled',
  projection: { title: 'Dinner', subtitle: 'Cancelled' }, actions: [], deepLink: '/meetup/m1' };

it('a cancelled one says so, and its notice stays a line', async () => {
  mockGet.mockResolvedValue(stored('cancelled'));
  mockMessages.push({ id: 'notice', senderId: 'other', createdAt: '2026-01-05T16:00:00Z', msgType: 'system', deleted: false, subtype: 'meetup_cancelled', body, card });
  await chat({ subtype: 'meetup_confirmed', body, card });
  expect(screen.getAllByText('Cancelled')).toHaveLength(1);
  expect(screen.getAllByText(body)).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Going' })).toBeNull();
});

it('the planner and the people going are called by their handle when they show no name', async () => {
  const people = stored('active');
  mockGet.mockResolvedValue({ ok: true, data: { ...people.data, totalGoing: 1,
    creator: { id: 'c', handle: 'lab_ana', displayName: null, avatarUrl: null },
    goingAttendees: [{ id: 'g', handle: 'zed_b', displayName: null, avatarUrl: null }] } });
  await chat({ subtype: 'meetup' });
  expect(screen.getByText('@lab_ana planned a meetup')).toBeTruthy();
  expect(screen.getByText('L', { includeHiddenElements: true })).toBeTruthy();
  expect(screen.getByText('Z', { includeHiddenElements: true })).toBeTruthy();
});

it('somebody the server names in no way (across a block) stays "Someone"', async () => {
  mockGet.mockResolvedValue({ ok: true, data: { ...stored('active').data, creator: { id: 'c', handle: null, displayName: null, avatarUrl: null } } });
  await chat({ subtype: 'meetup' });
  expect(screen.getByText('Someone planned a meetup')).toBeTruthy();
});

it('a deleted message is not a card', async () => {
  await chat({ subtype: 'meetup', deleted: true, body: '', card });
  expect(mockGet).not.toHaveBeenCalled();
  expect(screen.queryByText('Dinner')).toBeNull(); expect(screen.getByText('This message was deleted.')).toBeTruthy();
});
