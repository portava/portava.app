/**
 * A report of a message in a trip or circle chat keeps its words on both steps of the sheet: from the form "Back" leads
 * to the menu. There every way out, and every other action, has to ask before the words are dropped.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { GroupChatScreen } from '../GroupChatScreen.tsx';

// NOTE: intentionally exhaustive — a group thread with one message; the hook's transport has its own suite.
const mockMessages = [{ id: 'msg', senderId: 'other', createdAt: '2026-01-05T15:00:00Z', deleted: false, msgType: 'text', body: 'See you at the pier' }];
jest.mock('../../hooks/useGroupChat', () => ({
  useGroupChat: () => ({
    state: 'active', thread: { id: 'thread-1', title: null, memberAccess: 'member' },
    messages: mockMessages,
    sending: false, errorMessage: null, typingUserIds: [],
    reload: jest.fn(), send: jest.fn(), retrySend: jest.fn(), notifyTyping: jest.fn(), edit: jest.fn(), remove: jest.fn(), loadMore: jest.fn(),
  }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 36, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the viewer is all the screen reads.
jest.mock('../../context/SessionContext', () => ({ useSession: () => ({ userId: 'viewer', isAuthed: true, sessionRevision: 1 }) }));
jest.mock('../../services/friends', () => ({
  ...jest.requireActual('../../services/friends'),
  getTripMembers: jest.fn().mockResolvedValue({ ok: false }), getCircleMembers: jest.fn().mockResolvedValue({ ok: false }),
}));
const mockReport = jest.fn();
jest.mock('../../services/messaging', () => ({ ...jest.requireActual('../../services/messaging'), reportMessage: (...a: unknown[]) => mockReport(...a) }));

let alert: jest.SpyInstance;
beforeEach(async () => {
  mockReport.mockReset();
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<GroupChatScreen type="trip" id="group-1" />);
  await act(async () => {});
  await fireEvent(screen.getByText('See you at the pier'), 'longPress');
});
afterEach(() => alert.mockRestore());

const menu = () => screen.queryByLabelText('Reply') !== null;
const asked = () => alert.mock.calls.map(([title]) => title);
async function write() {
  await fireEvent.press(screen.getByLabelText('Report'));
  await fireEvent.press(screen.getByLabelText('Something else'));
  await fireEvent.changeText(screen.getByLabelText('Tell us more (optional)'), 'He asked for money');
}

const LEAVE = [
  ['a tap beside it', () => fireEvent.press(screen.getByLabelText('Close message actions'))],
  ['Android Back', () => fireEvent(screen.getByLabelText('Reply'), 'requestClose', {})],
  ['the escape of a screen reader', () => fireEvent(screen.getByLabelText('Reply'), 'accessibilityEscape')],
  ['Reply', () => fireEvent.press(screen.getByLabelText('Reply'))],
  ['Save message', () => fireEvent.press(screen.getByLabelText('Save message'))],
] as const;

it.each(LEAVE)('the menu, left by %s: asks once when a report was begun, and keeps its words', async (_name, leave) => {
  await write();
  await fireEvent.press(screen.getByText('Back'));
  expect(menu()).toBe(true);
  await leave();
  expect(asked()).toEqual(['Stop writing?']);
  expect(menu()).toBe(true);
  await act(async () => { alert.mock.calls[0]![2].find((b: { text: string }) => b.text === 'Keep writing').onPress(); });
  await fireEvent.press(screen.getByLabelText('Report'));
  expect(asked()).toEqual(['Stop writing?']); // the way back to the words is no way out
  expect(screen.getByLabelText('Tell us more (optional)').props.value).toBe('He asked for money');
});

it.each(LEAVE)('the menu, left by %s: closes at once when nothing was written', async (_name, leave) => {
  await leave();
  expect(asked()).not.toContain('Stop writing?');
  expect(menu()).toBe(false);
});

it('asks nothing while the report is being sent', async () => {
  let answer!: (r: unknown) => void;
  mockReport.mockImplementation(() => new Promise((done) => { answer = done; }));
  await write();
  await act(async () => { void fireEvent.press(screen.getByLabelText('Submit Report')); });
  await fireEvent.press(screen.getByLabelText('Close message actions'));
  expect(asked()).toEqual([]);
  await act(async () => { answer({ ok: true }); });
  expect(asked()).toEqual(['Report submitted']);
});
