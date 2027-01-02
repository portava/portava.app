/**
 * DiscoveryShareSheet — clear a search independently of dismissing the sheet.
 *
 * Accessibility inventory: A11Y-12 (the header close button had no name) and
 * A11Y-13 (the search clear button had no name). Mounts the real sheet with a
 * synthetic Discovery item; services are local spies and nothing is sent.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { DiscoveryShareSheet, type DiscoverySharePayload } from '../DiscoveryShareSheet.tsx';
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

// NOTE: intentionally exhaustive — KeyboardSafeScrollView wraps
// KeyboardAvoidingView which hits native modules not available under jest.
jest.mock('../ui/KeyboardSafeView.tsx', () => ({
  KeyboardSafeScrollView: ({ children, style }: any) => {
    const { View } = require('react-native');
    return <View style={style}>{children}</View>;
  },
}));

// NOTE: intentionally exhaustive — expo-router requires a navigation provider.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));

const ITEM: DiscoverySharePayload = { sourceId: 'synthetic-source', sourceType: 'place', title: 'The Rooftop Bar', category: 'Bar', city: 'Lisbon' };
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

beforeEach(() => {
  jest.clearAllMocks();
  (getMyThreads as jest.Mock).mockResolvedValue({ ok: true, data: { threads: [THREAD] } });
  (searchUsers as jest.Mock).mockResolvedValue({ ok: true, data: [{ id: 'synthetic-user-alice', displayName: 'Alice Travel', username: 'alicetravel', avatarUrl: null }] });
});

async function open() {
  const onClose = jest.fn();
  await render(<DiscoveryShareSheet visible item={ITEM} onClose={onClose} />);
  await screen.findByText('Robin');
  return onClose;
}

function expectNothingSent() {
  expect(sendMessage).not.toHaveBeenCalled();
  expect(openDirectThread).not.toHaveBeenCalled();
}

describe('DiscoveryShareSheet — clear search and close', () => {
  it('clears a search without dismissing the sheet or losing the note', async () => {
    const onClose = await open();
    await fireEvent.changeText(screen.getByPlaceholderText('Add a note (optional)…'), 'synthetic note');
    await fireEvent.changeText(screen.getByPlaceholderText('Search chats or find someone…'), 'alice');
    await screen.findByText('Alice Travel');
    const clear = screen.getByRole('button', { name: 'Clear search' });
    expectSeparateAction(clear);
    await fireEvent.press(clear);
    expect(screen.getByPlaceholderText('Search chats or find someone…').props.value).toBe('');
    expect(screen.queryByText('Alice Travel')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
    expect(screen.getByText('Share to Telegraph')).toBeTruthy();
    expect(screen.getByText('Robin')).toBeTruthy();
    expect(screen.getByDisplayValue('synthetic note')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expectNothingSent();
    await fireEvent.changeText(screen.getByPlaceholderText('Search chats or find someone…'), 'al');
    await waitFor(() => expect(searchUsers).toHaveBeenCalledTimes(2));
  });

  it('the named close button closes the sheet and sends nothing', async () => {
    const onClose = await open();
    await fireEvent.press(screen.getByText('Robin'));
    const close = screen.getByRole('button', { name: 'Close share sheet' });
    expectSeparateAction(close);
    await fireEvent.press(close);
    expect(onClose).toHaveBeenCalledTimes(1);
    expectNothingSent();
  });

  it('the back gesture closes the sheet and sends nothing', async () => {
    const onClose = await open();
    await fireEvent.press(screen.getByText('Robin'));
    await fireEvent(modalHost(), 'requestClose');
    expect(onClose).toHaveBeenCalledTimes(1);
    expectNothingSent();
  });
});
