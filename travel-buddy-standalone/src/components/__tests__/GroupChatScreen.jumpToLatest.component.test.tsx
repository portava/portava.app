/**
 * Trip and circle chat: "Jump to latest" goes to the end, and whoever takes hold of the list on its way keeps the
 * place they choose. The list tells of a finger or the wheel only if the screen passes it on, so the screen is mounted.
 */
import React from 'react';
import { Platform, ScrollView } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { GroupChatScreen } from '../GroupChatScreen.tsx';

let mockMessages: Record<string, unknown>[] = [];
// NOTE: intentionally exhaustive — a thread with the messages of each case; the hook's transport has its own suite.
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
  getTripMembers: jest.fn().mockResolvedValue({ ok: false }), getCircleMembers: jest.fn().mockResolvedValue({ ok: false }),
}));

const message = (n: number) => ({ id: `m${n}`, senderId: 'ben', createdAt: new Date(Date.UTC(2026, 0, 5, 1, n)).toISOString(), sequence: n,
  deleted: false, msgType: 'text', body: `row ${n}.`, displayBody: `row ${n}.`, senderName: 'Ben', senderHandle: 'ben' });
const list = () => screen.root!.queryAll((node) => node.type === 'RCTScrollView' && Array.isArray(node.props.data))[0]!;
const HEIGHT = 600;
let content = 4000, y = 0;
/** What the screen asked the list to do. */
const asked: { end?: boolean; animated?: boolean }[] = [];
const event = () => ({ nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 400, height: content }, layoutMeasurement: { width: 400, height: HEIGHT } }, timeStamp: Date.now() });
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
/** The list stands at each of these places in turn, and says so. */
const at = async (...places: number[]) => { for (const to of places) { y = to; await act(async () => { list().props.onScroll(event()); }); await wait(120); } };
/** A gesture the screen does not listen to does nothing, as on a phone. */
const gesture = (how: string) => act(async () => { list().props[how]?.(event()); });

/** Reads further up, taps "Jump to latest", and the list is on its way down. */
async function jumps(type: 'trip' | 'circle') {
  mockMessages = Array.from({ length: 30 }, (_, i) => message(i + 1));
  const view = await render(<GroupChatScreen type={type} id="group-1" />);
  await act(async () => { list().props.onContentSizeChange(400, content); });
  await at(3400, 2800, 2000);
  asked.length = 0;
  await fireEvent.press(screen.getByTestId('chat-new-messages'));
  expect(asked).toEqual([expect.objectContaining({ animated: true })]);
  await wait(120);
  await at(2300);
  return async () => {
    asked.length = 0;
    mockMessages = [...mockMessages, message(31)];
    await view.rerender(<GroupChatScreen type={type} id="group-1" memberLabel="Crew" />);
    content += 60;
    await act(async () => { list().props.onContentSizeChange(400, content); });
    await wait(200);
  };
}

beforeEach(() => {
  jest.useFakeTimers({ now: Date.UTC(2026, 0, 6) });
  content = 4000; y = 0; asked.length = 0;
  const prototype = (ScrollView as unknown as { prototype: { scrollTo: (to: object) => void; scrollToEnd: (to: object) => void } }).prototype;
  jest.spyOn(prototype, 'scrollTo').mockImplementation((to) => { asked.push(to); });
  jest.spyOn(prototype, 'scrollToEnd').mockImplementation((to) => { asked.push({ end: true, ...to }); });
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

describe.each(['trip', 'circle'] as const)('%s chat', (type) => {
  it.each([
    ['a finger on the phone', 'ios', 'onScrollBeginDrag', 300],
    ['a finger on the phone, the message much later', 'ios', 'onScrollBeginDrag', 1500],
    ['the wheel in a browser', 'web', 'onWheel', 300],
    ['a finger in a browser', 'web', 'onTouchMove', 300],
  ] as const)('%s takes the list on its way to the end: a new message leaves it there', async (_who, os, how, later) => {
    jest.replaceProperty(Platform, 'OS', os);
    const messageArrives = await jumps(type);
    await gesture(how);
    await at(2200, 2000, 1800, 1600);
    await wait(later);
    await messageArrives();
    expect(asked).toEqual([]);
  });

  it('a tap on the status bar takes it to the top: a new message leaves it there', async () => {
    const messageArrives = await jumps(type);
    await at(1200, 400, 0);
    await gesture('onScrollToTop');
    await messageArrives();
    expect(asked).toEqual([]);
  });

  it('nobody touches it, and the swipe before the tap still reports: a new message is shown', async () => {
    const messageArrives = await jumps(type);
    await at(2200);
    await messageArrives();
    expect(asked).toContainEqual(expect.objectContaining({ animated: false }));
  });
});
