/**
 * PostEngagementBar — the emoji reaction on a post (audit A0, 2027-01-02).
 *
 * The emoji reaction is its own write path (`/api/posts/:id/reactions`, one
 * reaction per person), beside the stamp. Its two handlers sent every choice
 * at once and drew whichever answer came back last, and a failed choice went
 * back to a snapshot taken when it was made. Measured on the candidate
 * (393cb6b42b): a second choice was sent while the first was still on its way,
 * the first answer put the first emoji back on screen, and changing a reaction
 * hid the whole row of the old emoji, also what other people had given.
 *
 * Pinned here:
 *
 *   1. choices are sent one after the other, in the order they were made, and
 *      the screen keeps showing the latest choice whatever comes back;
 *   2. a choice and its removal before the answer end with no reaction;
 *   3. changing a reaction takes one from the old count and hides nothing;
 *   4. a refused choice goes back to what the server last said, and says so;
 *   5. an earlier choice that fails does not undo the later one, and is not
 *      announced: the later one is what the person wants;
 *   6. an answer for a bar that is gone changes nothing and says nothing.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, act } from '@testing-library/react-native';

// NOTE: intentionally an exhaustive stub — requiring the actual component module
// would execute its heavy/native dependency imports under jest.
jest.mock('../CommentsSheet.tsx', () => ({ CommentsSheet: () => null }));
// NOTE: intentionally an exhaustive stub — requiring the actual component module
// would execute its heavy/native dependency imports under jest.
jest.mock('../ShareSheet.tsx', () => ({ ShareSheet: () => null }));
// NOTE: intentionally an exhaustive stub — requiring the actual component module
// would execute its heavy/native dependency imports under jest.
jest.mock('../EngagementUserListSheet.tsx', () => ({ EngagementUserListSheet: () => null }));
// NOTE: PostSaversSheet calls useSafeAreaInsets(), which requires SafeAreaProvider.
// Stub the whole module so the test tree stays shallow and provider-free.
jest.mock('../PostSaversSheet.tsx', () => ({ PostSaversSheet: () => null }));
// NOTE: intentionally an exhaustive stub — the stamp has its own tests; the
// emoji reaction beside it is what runs here.
jest.mock('../stamps/StampButton.tsx', () => ({ StampButton: () => null }));

type PickerProps = { myReaction: string | null; onSelect: (emoji: string) => void; onRemove: () => void };
let mockPicker: PickerProps | null = null;
// NOTE: intentional stand-in — the picker and the summary have their own looks.
// Here the picker hands its two actions to the test, and the summary writes
// out what it was given.
jest.mock('../ReactionPicker.tsx', () => {
  const React = jest.requireActual('react');
  const { Text } = jest.requireActual('react-native');
  return {
    ReactionPicker: (props: PickerProps) => { mockPicker = props; return null; },
    ReactionSummary: ({ reactions }: { reactions: Array<{ emoji: string; count: number }> }) =>
      React.createElement(Text, { testID: 'reaction-summary' }, JSON.stringify(Object.fromEntries(reactions.map((r) => [r.emoji, r.count])))),
  };
});

const mockGet = jest.fn();
const mockReact = jest.fn();
const mockRemove = jest.fn();
jest.mock('../../services/postEngagement.ts', () => ({
  ...jest.requireActual('../../services/postEngagement.ts'),
  getReactions: (...a: unknown[]) => mockGet(...a),
  reactToPost: (...a: unknown[]) => mockReact(...a),
  removeReaction: (...a: unknown[]) => mockRemove(...a),
  recordShare: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../context/SessionContext.tsx'),
  useSession: () => ({ userId: 'user-test-1', isAuthed: true }),
}));

import { PostEngagementBar } from '../PostEngagementBar.tsx';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

type Answer = { reactions: Array<{ emoji: string; count: number }>; myReaction: string | null; total: number } | null;
const state = (mine: string | null, counts: Record<string, number>): Answer => ({
  reactions: Object.entries(counts).map(([emoji, count]) => ({ emoji, count })),
  myReaction: mine,
  total: Object.values(counts).reduce((a, b) => a + b, 0),
});
const open = () => { let answer!: (v: Answer) => void; return { promise: new Promise<Answer>((r) => { answer = r; }), answer: (v: Answer) => answer(v) }; };

async function mount(server: Answer = state(null, {})) {
  mockGet.mockResolvedValue(server);
  const view = await render(
    <PostEngagementBar postId="p1" stampCount={0} commentCount={0} isStampedByViewer={false} canStamp canComment canShare />,
  );
  await act(async () => {}); // the first read of the reactions
  const counts = () => { const summary = view.queryByTestId('reaction-summary'); return summary ? JSON.parse(String(summary.props.children)) : {}; };
  return { view, counts };
}
const mine = () => mockPicker!.myReaction;
const choose = (emoji: string) => act(async () => { mockPicker!.onSelect(emoji); });
const takeBack = () => act(async () => { mockPicker!.onRemove(); });

let said: jest.SpyInstance;
beforeEach(() => {
  mockPicker = null;
  for (const m of [mockGet, mockReact, mockRemove]) m.mockReset();
  said = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => said.mockRestore());

describe('PostEngagementBar — one emoji reaction, the latest choice', () => {
  it('two choices are sent one after the other, and the second is what stays', async () => {
    const first = open(), second = open();
    mockReact.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { counts } = await mount();
    await choose('❤️');
    await choose('🔥');
    expect(mine()).toBe('🔥'); // at once
    expect(counts()).toEqual({ '🔥': 1 });
    expect(mockReact.mock.calls).toEqual([['p1', '❤️']]); // the second waits for the first
    await act(async () => { first.answer(state('❤️', { '❤️': 1 })); });
    expect(mine()).toBe('🔥'); // the first answer does not put the heart back
    expect(mockReact.mock.calls).toEqual([['p1', '❤️'], ['p1', '🔥']]);
    await act(async () => { second.answer(state('🔥', { '🔥': 1 })); });
    expect(mine()).toBe('🔥');
    expect(counts()).toEqual({ '🔥': 1 });
    expect(said).not.toHaveBeenCalled();
  });

  it('a choice and its removal before the answer end with no reaction', async () => {
    const chosen = open(), removed = open();
    mockReact.mockReturnValueOnce(chosen.promise);
    mockRemove.mockReturnValueOnce(removed.promise);
    const { counts } = await mount();
    await choose('❤️');
    await takeBack();
    expect(mine()).toBeNull();
    expect(counts()).toEqual({});
    expect(mockRemove).not.toHaveBeenCalled(); // waits for the choice to be answered
    await act(async () => { chosen.answer(state('❤️', { '❤️': 1 })); });
    expect(mine()).toBeNull();
    expect(mockRemove.mock.calls).toEqual([['p1']]);
    await act(async () => { removed.answer(state(null, {})); });
    expect(mine()).toBeNull();
    expect(counts()).toEqual({});
  });

  it('changing a reaction takes one from the old count and hides nothing of what others gave', async () => {
    mockReact.mockReturnValue(open().promise);
    const { counts } = await mount(state('👍', { '👍': 5, '🔥': 2 }));
    await choose('🔥');
    expect(mine()).toBe('🔥');
    expect(counts()).toEqual({ '👍': 4, '🔥': 3 });
  });

  it('taking back the only reaction of its kind removes the row, and never counts below nothing', async () => {
    mockRemove.mockReturnValue(open().promise);
    const { counts } = await mount(state('👍', { '👍': 1, '🔥': 2 }));
    await takeBack();
    expect(mine()).toBeNull();
    expect(counts()).toEqual({ '🔥': 2 });
  });

  it('a refused choice goes back to what the server last said, and says so once', async () => {
    mockReact.mockResolvedValue(null);
    const { counts } = await mount(state('👍', { '👍': 5 }));
    await choose('❤️');
    expect(mine()).toBe('👍');
    expect(counts()).toEqual({ '👍': 5 });
    expect(said.mock.calls.map(([title]) => title)).toEqual(['Could not save your reaction']);
  });

  it('a refused removal stays as it was, and says so once', async () => {
    mockRemove.mockResolvedValue(null);
    const { counts } = await mount(state('👍', { '👍': 5 }));
    await takeBack();
    expect(mine()).toBe('👍');
    expect(counts()).toEqual({ '👍': 5 });
    expect(said.mock.calls.map(([title]) => title)).toEqual(['Could not take back your reaction']);
  });

  it('an earlier choice that fails does not undo the later one, and is not announced', async () => {
    const first = open(), second = open();
    mockReact.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { counts } = await mount(state(null, { '👍': 2 }));
    await choose('❤️');
    await choose('🔥');
    await act(async () => { first.answer(null); });
    expect(mine()).toBe('🔥');
    expect(said).not.toHaveBeenCalled();
    await act(async () => { second.answer(state('🔥', { '👍': 2, '🔥': 1 })); });
    expect(mine()).toBe('🔥');
    expect(counts()).toEqual({ '👍': 2, '🔥': 1 });
  });

  it('a later choice that fails goes back to the earlier one the server kept', async () => {
    const first = open(), second = open();
    mockReact.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { counts } = await mount();
    await choose('❤️');
    await choose('🔥');
    await act(async () => { first.answer(state('❤️', { '❤️': 1 })); });
    await act(async () => { second.answer(null); });
    expect(mine()).toBe('❤️');
    expect(counts()).toEqual({ '❤️': 1 });
    expect(said.mock.calls.map(([title]) => title)).toEqual(['Could not save your reaction']);
  });

  // Review of the join, 2027-01-02: a choice that waited for its turn was dropped with the page, so the server kept the reaction.
  it('a reaction taken back just before the page is left is still taken back on the server', async () => {
    const chosen = open();
    mockReact.mockReturnValueOnce(chosen.promise);
    mockRemove.mockResolvedValue(state(null, {}));
    const { view } = await mount();
    await choose('❤️');
    await takeBack();
    await act(async () => { view.unmount(); });
    await act(async () => { chosen.answer(state('❤️', { '❤️': 1 })); });
    expect(mockRemove.mock.calls).toEqual([['p1']]);
    expect(said).not.toHaveBeenCalled();
  });

  it('a waiting choice is never sent for another account', async () => {
    const chosen = open();
    mockReact.mockReturnValueOnce(chosen.promise);
    setDiscoveryViewerFromSession('ana');
    const { view } = await mount();
    await choose('❤️');
    await choose('🔥');
    await act(async () => { view.unmount(); });
    setDiscoveryViewerFromSession('ben');
    await act(async () => { chosen.answer(state('❤️', { '❤️': 1 })); });
    expect(mockReact.mock.calls).toEqual([['p1', '❤️']]);
  });

  it('an answer for a bar that is gone changes nothing and says nothing', async () => {
    const pending = open();
    mockReact.mockReturnValue(pending.promise);
    const { view } = await mount();
    await choose('❤️');
    await act(async () => { view.unmount(); });
    await act(async () => { pending.answer(null); });
    expect(said).not.toHaveBeenCalled();
  });
});
