/**
 * The group chat of a trip or a circle names the sender of a message also when that person does not show a name. The
 * server then sends the handle alone (GET /trips/:id/chat, GET /circles/:id/chat), which is the case for most people.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { GroupChatScreen } from '../GroupChatScreen.tsx';

const mockMessages: Record<string, unknown>[] = [];
// NOTE: intentionally exhaustive — a group thread with one message; the hook's transport has its own suite.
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
// NOTE: intentionally exhaustive — the viewer is all the screen reads.
jest.mock('../../context/SessionContext', () => ({ useSession: () => ({ userId: 'viewer', isAuthed: true, sessionRevision: 1 }) }));
jest.mock('../../services/friends', () => ({
  ...jest.requireActual('../../services/friends'),
  getTripMembers: jest.fn().mockResolvedValue({ ok: false }),
  getCircleMembers: jest.fn().mockResolvedValue({ ok: false }),
}));

async function chat(senderName: string | null, senderHandle: string | null, more: Record<string, unknown> = {}) {
  mockMessages.splice(0, Infinity, { id: 'msg', senderId: 'ben', createdAt: '2026-01-05T15:00:00Z', deleted: false, msgType: 'text', body: 'See you at nine', senderName, senderHandle, ...more });
  await render(<GroupChatScreen type="trip" id="group-1" />);
  await act(async () => {});
}
const spoken = () => screen.getByTestId('msg-sender-identity-msg').props.accessibilityLabel;

it('without a shown name the handle is drawn, spoken and quoted', async () => {
  await chat(null, 'lab_ben');
  expect(screen.getByText('@lab_ben')).toBeTruthy();
  expect(spoken()).toBe('@lab_ben');
  await act(async () => { fireEvent(screen.getByText('See you at nine'), 'longPress'); });
  await act(async () => { fireEvent.press(screen.getByLabelText('Reply')); });
  expect(screen.queryByText('Someone')).toBeNull();
  expect(screen.getAllByText('@lab_ben')).toHaveLength(2);
});

it('a picture carries the handle', async () => {
  await chat(null, 'lab_ben', { msgType: 'media', body: null, mediaUrl: 'https://media.test/a.jpg', mediaType: 'image' });
  expect(screen.getByText('@lab_ben')).toBeTruthy();
});

it('a shown name stays a name', async () => {
  await chat('Ben Ito', 'lab_ben');
  expect(screen.getByText('Ben Ito')).toBeTruthy();
  expect(spoken()).toBe('Ben Ito');
});

const ben = { senderId: 'ben', createdAt: '2026-01-05T15:00:00Z', deleted: false, msgType: 'text', body: 'See you at nine', senderName: 'Ben Ito', senderHandle: 'lab_ben' };
it.each([['meetup', { msgType: 'system', subtype: 'meetup' }], ['shared place', { msgType: 'portava_object' }], ['text', {}]])(
  'the words after a deleted %s carry the name again', async (_what, kind) => {
    mockMessages.splice(0, Infinity, { ...ben, ...kind, id: 'gone', deleted: true, body: null }, { ...ben, id: 'next' });
    await render(<GroupChatScreen type="trip" id="group-1" />);
    await act(async () => {});
    expect(screen.getByText('See you at nine')).toBeTruthy();
    expect(screen.getAllByText('Ben Ito')).toHaveLength(1);
  });

it('a deleted picture is not drawn, also while its address is still here', async () => {
  await chat('Ben Ito', 'lab_ben', { msgType: 'media', body: null, mediaUrl: 'https://media.test/a.jpg', mediaType: 'image', deleted: true });
  expect(screen.getByText('This message was deleted.')).toBeTruthy();
});

it('somebody the server does not name stays unnamed', async () => {
  await chat(null, null);
  expect(screen.queryByText(/@/)).toBeNull();
  expect(spoken()).toBe('Message sender');
});
