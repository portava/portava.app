/**
 * While the blocks table cannot be read, GET /me/threads answers 200, leaves
 * circle chats out and names that in `degraded`. A sheet that lists chats then
 * shows the ones that came, says that some are missing and offers another try.
 * It never says that there are no chats, or that nothing was found in them.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const mockThreads = jest.fn();
// NOTE: intentionally exhaustive — the real service reaches the network; only the chat list is read here.
jest.mock('../../services/messaging.ts', () => ({ getMyThreads: () => mockThreads(), sendMessage: jest.fn(), openDirectThread: jest.fn() }));
// NOTE: intentional stub — the traveler search has its own suite; here it finds nobody.
jest.mock('../../services/follows.ts', () => ({ searchUsers: async () => ({ ok: true, data: [] }) }));
// NOTE: intentional stub — no post is read or shared here.
jest.mock('../../services/posts.ts', () => ({ capturePostShare: () => ({ check: async () => true, isCurrent: () => true }) }));
// NOTE: intentional stub — its own suite covers saving a post.
jest.mock('../PostSaveDestinationPanel.tsx', () => ({ PostSaveDestinationPanel: () => null }));
jest.mock('../../services/memorySocial.ts', () => ({
  ...jest.requireActual('../../services/memorySocial.ts'),
  prepareMemoryShare: async () => ({ ok: true, share: { objectType: 'MEMORY', objectId: 'm', deepLink: '/memory/m', public: false } }),
}));
const mockProjection = jest.fn();
// NOTE: intentional stub — what the server knows about one chat; the real one reaches the network.
jest.mock('../../features/telegraph/conversation/conversationProjection.ts', () => ({ fetchConversationProjection: () => mockProjection() }));
jest.mock('../../services/memoryOwnerRequest.ts', () => ({ ...jest.requireActual('../../services/memoryOwnerRequest.ts'), detailSession: () => ({ isCurrent: () => true }) }));
// NOTE: the native safe-area provider is unavailable in the test renderer.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

import { DiscoveryShareSheet } from '../DiscoveryShareSheet.tsx';
import { ShareSheet } from '../ShareSheet.tsx';
import { ThreadPickerSheet } from '../ThreadPickerSheet.tsx';
import { MemoryShareSheet } from '../../features/memories/social/MemoryShareSheet.tsx';

const NOTE = 'Some chats could not be loaded.';
const RETRY = { name: 'Retry loading chats' };
const chat = (id: string, more = {}) => ({ id, title: `Chat ${id}`, threadType: 'group', otherMembers: [], archivedAt: null, ...more });
const answer = (threads: unknown[], degraded?: string[]) => ({ ok: true, data: { threads, ...(degraded ? { degraded } : {}) } });
const MISSING = ['circle_chats'];
const access = { viewerId: 'me', signal: new AbortController().signal, isCurrent: () => true } as never;

const SHEETS: [string, string, unknown[], () => Promise<unknown>][] = [
  ['ShareSheet', 'No existing chats yet.', [], async () => {
    await render(<ShareSheet visible postId="post" onClose={jest.fn()} />);
    await fireEvent.press(screen.getByText('Send in a chat'));
  }],
  ['DiscoveryShareSheet', 'No existing chats yet.', [], () => render(<DiscoveryShareSheet visible onClose={jest.fn()} item={{ sourceId: 's', sourceType: 'place', title: 'Quiet bay', category: 'beach', city: 'Cebu' }} />)],
  // This one hides archived and booking chats itself, so rows can come and none is left to show.
  ['ThreadPickerSheet', 'You have no chats yet. Start one from Messages, then share here.', [chat('old', { archivedAt: '2026-01-01' }), chat('job', { threadType: 'rent_buddy_booking' })],
    () => render(<ThreadPickerSheet visible title="Share" onCancel={jest.fn()} onPick={jest.fn()} />)],
  ['MemoryShareSheet', 'You have no chats yet.', [], () => render(<MemoryShareSheet memoryId="m" access={access} onClose={jest.fn()} />)],
];

beforeEach(() => { mockThreads.mockReset(); });

it('sharing a memory: a chat without a title is named after its people, as @handle without a shown name (291)', async () => {
  mockThreads.mockResolvedValue(answer([chat('a', { title: null, otherMembers: [{ id: 'u-1', name: null, handle: 'lab_ana' }, { id: 'u-2', name: 'Ben', handle: 'ben' }] })]));
  await render(<MemoryShareSheet memoryId="m" access={access} onClose={jest.fn()} />);
  expect(await screen.findByText('@lab_ana, Ben')).toBeTruthy();
  expect(screen.getByLabelText('@lab_ana, Ben, Send')).toBeTruthy();
});

describe.each(SHEETS)('%s', (_name, none, hidden, open) => {
  it('shows the chats that came, says that some are missing, and a complete answer clears that', async () => {
    mockThreads.mockResolvedValueOnce(answer([chat('a')], MISSING)).mockResolvedValue(answer([chat('a'), chat('b')]));
    await open();
    expect(await screen.findByText('Chat a')).toBeTruthy();
    expect(screen.getByRole('alert', { name: NOTE })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', RETRY));
    expect(await screen.findByText('Chat b')).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(mockThreads).toHaveBeenCalledTimes(2);
  });

  it('with no row to show does not say that there are no chats', async () => {
    mockThreads.mockResolvedValue(answer(hidden, MISSING));
    await open();
    expect(await screen.findByText(NOTE)).toBeTruthy();
    expect(screen.queryByText(none)).toBeNull();
  });

  it('a failed second try does not turn it into "no chats", and can be repeated', async () => {
    mockThreads.mockResolvedValueOnce(answer(hidden, MISSING)).mockResolvedValue({ ok: false, data: null });
    await open();
    await fireEvent.press(await screen.findByRole('button', RETRY));
    expect(mockThreads).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(none)).toBeNull();
    expect(screen.getByText(/could not be loaded/)).toBeTruthy();
    expect(screen.getByText('Try again')).toBeTruthy();
  });

  it('a failed second try leaves the chats that came before', async () => {
    mockThreads.mockResolvedValueOnce(answer([chat('a')], MISSING)).mockResolvedValue({ ok: false, data: null });
    await open();
    await fireEvent.press(await screen.findByRole('button', RETRY));
    expect(await screen.findByText('Chat a')).toBeTruthy();
    expect(mockThreads).toHaveBeenCalledTimes(2);
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(screen.getByRole('button', RETRY)).toBeTruthy();
  });

  it('says that there are no chats when the answer is complete', async () => {
    mockThreads.mockResolvedValue(answer(hidden));
    await open();
    expect(await screen.findByText(none)).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

describe.each(SHEETS.slice(0, 2))('the search of %s', (_name, _none, _hidden, open) => {
  afterEach(() => { jest.useRealTimers(); });

  it.each([[MISSING, 'No people found for "zoe". Not all of your chats could be searched.'], [undefined, /^No (people or chats found|results) for "zoe"\.$/]])(
    'claims nothing about chats it did not get (degraded: %s)', async (degraded, text) => {
      jest.useFakeTimers();
      mockThreads.mockResolvedValue(answer([chat('a')], degraded));
      await open();
      await fireEvent.changeText(screen.getByPlaceholderText('Search chats or find someone…'), 'zoe');
      await act(async () => { await jest.advanceTimersByTimeAsync(400); });
      expect(screen.getByText(text)).toBeTruthy();
    });

  it('drops the choice of a chat that the second answer no longer lists', async () => {
    mockThreads.mockResolvedValueOnce(answer([chat('a')], MISSING)).mockResolvedValue(answer([chat('b')]));
    await open();
    await fireEvent.press(await screen.findByText('Chat a'));
    const send = () => screen.getByRole('button', { name: 'Send' });
    expect(send()).toBeEnabled();
    await fireEvent.press(screen.getByRole('button', RETRY));
    await screen.findByText('Chat b');
    expect(send()).toBeDisabled();
  });
});

describe.each([SHEETS[0], SHEETS[3]])('%s: the server does not say whether the chosen chat is encrypted', (_name, _none, _hidden, open) => {
  const facts = { capabilities: { canSendMessage: false }, degraded: false, conversation: { memberCount: null, isE2ee: null, degraded: false } };
  it.each([
    ['somebody who may not write there is told that, and not to try again', facts, "You can't send messages in this chat, so nothing was sent."],
    ['CONTROL: a check that was not complete can be tried again', { ...facts, degraded: true }, 'We could not check whether this chat is encrypted, so nothing was sent. Please try again.'],
    ['CONTROL: so can one without an answer', null, 'We could not check whether this chat is encrypted, so nothing was sent. Please try again.'],
  ])('%s', async (_what, projection, words) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    try {
      mockThreads.mockResolvedValue(answer([chat('a')]));
      mockProjection.mockReset().mockResolvedValue(projection);
      await open();
      await fireEvent.press(await screen.findByText('Chat a'));
      if (screen.queryByRole('button', { name: 'Send' })) await fireEvent.press(screen.getByRole('button', { name: 'Send' }));
      expect(mockProjection).toHaveBeenCalledTimes(1);
      expect(alert.mock.calls.map((call) => call.slice(0, 2))).toEqual([['Could not send', words]]);
    } finally { alert.mockRestore(); }
  });
});

it('sharing a memory: a note that was typed is not dropped without a question while the chats are read again', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined), close = jest.fn();
  try {
    mockThreads.mockResolvedValueOnce(answer([chat('a')], MISSING)).mockReturnValue(new Promise(() => {}));
    await render(<MemoryShareSheet memoryId="m" access={access} onClose={close} />);
    await fireEvent.changeText(await screen.findByLabelText('Note (optional)'), 'For Ana');
    await fireEvent.press(screen.getByRole('button', RETRY));
    expect(screen.queryByLabelText('Note (optional)')).toBeNull();
    await fireEvent.press(screen.getByTestId('memory-share-sheet-backdrop'));
    expect([alert.mock.calls.map(([title]) => title), close.mock.calls.length]).toEqual([['Stop writing?'], 0]);
  } finally { alert.mockRestore(); }
});
