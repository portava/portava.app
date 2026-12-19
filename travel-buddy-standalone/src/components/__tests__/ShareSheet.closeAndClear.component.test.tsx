/**
 * ShareSheet — close from the menu and the chat picker; clear a search
 * without dismissing the sheet.
 *
 * Accessibility inventory: A11Y-12 (the header close button in the menu and in
 * the picker had no name) and A11Y-13 (the search clear button had no name).
 * Mounts the real sheet with synthetic chats and people; every service is a
 * local spy and no message, clipboard write or native share happens.
 */
import React from 'react';
import { Share } from 'react-native';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { ShareSheet } from '../ShareSheet.tsx';
import { getMyThreads, openDirectThread, sendMessage } from '../../services/messaging.ts';
import { searchUsers } from '../../services/follows.ts';

// NOTE: intentionally exhaustive — messaging service imports Supabase/apiToken
// native deps; only getMyThreads/sendMessage/openDirectThread are reachable here.
jest.mock('../../services/messaging.ts', () => ({
  getMyThreads: jest.fn(),
  sendMessage: jest.fn(async () => ({ ok: true })),
  openDirectThread: jest.fn(async () => ({ ok: true, data: { threadId: 'synthetic-thread-new' } })),
}));

// NOTE: intentionally exhaustive — follows service imports Supabase/apiToken
// native deps; only searchUsers is used by this sheet.
jest.mock('../../services/follows.ts', () => ({ searchUsers: jest.fn() }));

// NOTE: intentionally exhaustive — posts service imports Supabase/apiToken
// native deps; nothing in these paths shares or reads a post.
jest.mock('../../services/posts.ts', () => ({ getPostById: jest.fn(), capturePostShare: jest.fn() }));

// NOTE: intentionally exhaustive — react-native-safe-area-context has native
// module internals that are not safe under jest.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaView: ({ children }: any) => {
    const { View } = require('react-native');
    return <View>{children}</View>;
  },
}));

// NOTE: intentionally exhaustive — expo-clipboard requires a native module.
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => {}) }));

// NOTE: intentionally exhaustive — expo-router requires a navigation provider.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));

const THREAD = {
  id: 'synthetic-thread-1', threadType: 'direct', title: null, isE2ee: false,
  otherMembers: [{ id: 'synthetic-user-robin', name: 'Robin', handle: 'robin', avatarUrl: null }],
};

function modalHost() {
  const stack: unknown[] = [screen.root];
  while (stack.length) {
    const node = stack.pop() as { props?: Record<string, unknown>; children?: unknown[] } | string | null;
    if (!node || typeof node === 'string') continue;
    if (typeof node.props?.onRequestClose === 'function') return node as Parameters<typeof fireEvent>[0];
    stack.push(...(node.children ?? []));
  }
  throw new Error('No modal host with onRequestClose');
}

let shareSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  shareSpy = jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.dismissedAction } as never);
  (getMyThreads as jest.Mock).mockResolvedValue({ ok: true, data: { threads: [THREAD] } });
  (searchUsers as jest.Mock).mockResolvedValue({ ok: true, data: [{ id: 'synthetic-user-bob', displayName: 'Bob Explorer', username: 'bobexplorer', avatarUrl: null }] });
});
afterEach(() => { shareSpy.mockRestore(); });

async function open() {
  const onClose = jest.fn();
  const onShareSuccess = jest.fn();
  await render(<ShareSheet visible postId="synthetic-post" onClose={onClose} onShareSuccess={onShareSuccess} />);
  await screen.findByText('Send in a chat');
  return { onClose, onShareSuccess };
}

async function openPicker() {
  await fireEvent.press(screen.getByText('Send in a chat'));
  await screen.findByRole('button', { name: 'Select Robin' });
}

function expectNothingShared(spies: { onShareSuccess: jest.Mock }) {
  expect(sendMessage).not.toHaveBeenCalled();
  expect(openDirectThread).not.toHaveBeenCalled();
  expect(Clipboard.setStringAsync).not.toHaveBeenCalled();
  expect(shareSpy).not.toHaveBeenCalled();
  expect(spies.onShareSuccess).not.toHaveBeenCalled();
}

describe('ShareSheet — close and clear', () => {
  it('closes from the menu with the named close button', async () => {
    const spies = await open();
    const close = screen.getByRole('button', { name: 'Close' });
    expectSeparateAction(close);
    // The labelled backdrop stays as a second way out.
    expect(screen.getByRole('button', { name: 'Close share sheet' })).toBeTruthy();
    await fireEvent.press(close);
    expect(spies.onClose).toHaveBeenCalledTimes(1);
    expectNothingShared(spies);
  });

  it('closes from the chat picker with a chat selected, sending nothing', async () => {
    const spies = await open();
    await openPicker();
    await fireEvent.press(screen.getByRole('button', { name: 'Select Robin' }));
    expect(screen.getByRole('button', { name: 'Select Robin' }).props.accessibilityState).toMatchObject({ selected: true });
    const close = screen.getByRole('button', { name: 'Close' });
    expectSeparateAction(close);
    await fireEvent.press(close);
    expect(spies.onClose).toHaveBeenCalledTimes(1);
    expectNothingShared(spies);
  });

  it('the back gesture closes the picker, sending nothing', async () => {
    const spies = await open();
    await openPicker();
    await fireEvent.press(screen.getByRole('button', { name: 'Select Robin' }));
    await fireEvent(modalHost(), 'requestClose');
    expect(spies.onClose).toHaveBeenCalledTimes(1);
    expectNothingShared(spies);
  });

  it('clears a search without dismissing the sheet or losing the note', async () => {
    const spies = await open();
    await openPicker();
    await fireEvent.changeText(screen.getByPlaceholderText('Add a note (optional)…'), 'synthetic note');
    const search = screen.getByPlaceholderText('Search chats or find someone…');
    await fireEvent.changeText(search, 'bob');
    await screen.findByText('Bob Explorer');
    const clear = screen.getByRole('button', { name: 'Clear search' });
    expectSeparateAction(clear);
    await fireEvent.press(clear);
    expect(screen.getByPlaceholderText('Search chats or find someone…').props.value).toBe('');
    expect(screen.queryByText('Bob Explorer')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
    expect(screen.getByText('Send to')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Select Robin' })).toBeTruthy();
    expect(screen.getByDisplayValue('synthetic note')).toBeTruthy();
    expect(spies.onClose).not.toHaveBeenCalled();
    expectNothingShared(spies);
    // Searching again after clearing still works.
    await fireEvent.changeText(screen.getByPlaceholderText('Search chats or find someone…'), 'bo');
    await waitFor(() => expect(searchUsers).toHaveBeenCalledTimes(2));
  });
});
