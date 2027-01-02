/**
 * useHighlightRingState — a friend's Highlights do not outlive the viewer's
 * access to them.
 *
 * The ring carries the Highlights themselves (media, captions): whatever it
 * holds, the viewer opens. The cache was keyed by the person being looked AT
 * only, so for up to a minute it answered account B with account A's read, and
 * answered a viewer who had just blocked or unfollowed the owner with the read
 * from before. These mount the hook the way a card does and hold the replies.
 *
 * Synthetic accounts only. Run with: pnpm test:component
 */
import React from 'react';
import { Text } from 'react-native';
import { act, render } from '@testing-library/react-native';

const mockFetchUserHighlights = jest.fn();
jest.mock('../../services/highlights.ts', () => ({
  ...jest.requireActual('../../services/highlights.ts'),
  fetchUserHighlights: (...args: unknown[]) => mockFetchUserHighlights(...args),
}));
jest.mock('../../services/highlightViewedStorage.ts', () => ({
  ...jest.requireActual('../../services/highlightViewedStorage.ts'),
  initViewedIds: async () => {},
}));

import { invalidateHighlightCache, useHighlightRingState } from '../useHighlightRingState.ts';
import {
  _resetDiscoveryViewerScopeForTests, invalidateDiscoveryCaches, setDiscoveryViewerFromSession,
} from '../../services/discoveryViewerScope.ts';

const OWNER = 'owner-c';
const hl = (caption: string) => ({
  id: `h-${caption}`, ownerId: OWNER, mediaUrl: `https://example.test/${caption}.jpg`, mediaType: 'image/jpeg',
  videoDurationSeconds: null, caption, locationName: null, locationCity: null, locationCountry: null,
  visibility: 'circle_only' as const, expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  createdAt: new Date().toISOString(), deletedAt: null, author: null, viewCount: 0, likeCount: 0,
  viewedByMe: false, likedByMe: false, filterId: 'none', filterIntensity: 0,
});
const visible = (caption: string) => ({ ok: true, data: [hl(caption)] });
const nothing = { ok: true, data: [] };

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });

const painted: string[] = [];
function Ring({ userId = OWNER }: { userId?: string }) {
  const state = useHighlightRingState(userId);
  const text = state === null ? 'loading' : state.highlights.map((h) => h.caption).join(',') || 'none';
  painted.push(text);
  return <Text testID="ring">{text}</Text>;
}

beforeEach(async () => {
  mockFetchUserHighlights.mockReset(); invalidateHighlightCache(OWNER);
  await act(async () => { _resetDiscoveryViewerScopeForTests(); setDiscoveryViewerFromSession('viewer-a'); });
  painted.length = 0;
});

describe('warm cache', () => {
  it('serves the same viewer from one read (positive control)', async () => {
    mockFetchUserHighlights.mockResolvedValue(visible('private'));
    const first = await render(<Ring />); await settle();
    expect(first.getByTestId('ring')).toHaveTextContent('private');
    await first.unmount();
    const again = await render(<Ring />); await settle();
    expect(again.getByTestId('ring')).toHaveTextContent('private');
    expect(mockFetchUserHighlights).toHaveBeenCalledTimes(1);
  });

  it('A → B → A: B never paints A\'s answer, and A is read again on return', async () => {
    mockFetchUserHighlights.mockResolvedValueOnce(visible('for-a'));
    const a = await render(<Ring />); await settle(); await a.unmount();

    await act(async () => { setDiscoveryViewerFromSession('viewer-b'); });
    painted.length = 0;
    mockFetchUserHighlights.mockResolvedValueOnce(nothing);
    const b = await render(<Ring />); await settle();
    expect(painted).not.toContain('for-a');
    expect(b.getByTestId('ring')).toHaveTextContent('none');
    await b.unmount();

    await act(async () => { setDiscoveryViewerFromSession('viewer-a'); });
    painted.length = 0;
    mockFetchUserHighlights.mockResolvedValueOnce(visible('for-a-again'));
    const back = await render(<Ring />); await settle();
    expect(painted).not.toContain('none');
    expect(back.getByTestId('ring')).toHaveTextContent('for-a-again');
  });

  it('a block or unfollow before remount forces a new read', async () => {
    mockFetchUserHighlights.mockResolvedValueOnce(visible('private'));
    const before = await render(<Ring />); await settle(); await before.unmount();
    await act(async () => { invalidateDiscoveryCaches(); });
    painted.length = 0;
    mockFetchUserHighlights.mockResolvedValueOnce(nothing);
    const after = await render(<Ring />); await settle();
    expect(painted).not.toContain('private');
    expect(after.getByTestId('ring')).toHaveTextContent('none');
  });

  it('offline after the block, the earlier answer is not served', async () => {
    mockFetchUserHighlights.mockResolvedValueOnce(visible('private'));
    const before = await render(<Ring />); await settle(); await before.unmount();
    await act(async () => { invalidateDiscoveryCaches(); });
    painted.length = 0;
    mockFetchUserHighlights.mockResolvedValue({ ok: false, data: null, errorKind: 'network' });
    await render(<Ring />); await settle();
    expect(painted).not.toContain('private');
  });
});

describe('mounted ring', () => {
  it('drops the Highlights in the same turn as the block, and reads again', async () => {
    mockFetchUserHighlights.mockResolvedValueOnce(visible('private'));
    const view = await render(<Ring />); await settle();
    expect(view.getByTestId('ring')).toHaveTextContent('private');

    const next = deferred<unknown>();
    mockFetchUserHighlights.mockImplementationOnce(() => next.promise);
    await act(async () => { invalidateDiscoveryCaches(); });
    expect(view.getByTestId('ring')).toHaveTextContent('loading');
    await act(async () => { next.resolve(nothing); }); await settle();
    expect(view.getByTestId('ring')).toHaveTextContent('none');
  });

  it('restored access paints the new answer', async () => {
    mockFetchUserHighlights.mockResolvedValueOnce(nothing);
    const view = await render(<Ring />); await settle();
    mockFetchUserHighlights.mockResolvedValueOnce(visible('restored'));
    await act(async () => { invalidateDiscoveryCaches(); }); await settle();
    expect(view.getByTestId('ring')).toHaveTextContent('restored');
  });

  it('the first report of who is signed in keeps a pending read usable', async () => {
    await act(async () => { _resetDiscoveryViewerScopeForTests(); });
    mockFetchUserHighlights.mockResolvedValue(visible('mine'));
    const view = await render(<Ring />);
    await act(async () => { setDiscoveryViewerFromSession('viewer-a'); }); await settle();
    expect(view.getByTestId('ring')).toHaveTextContent('mine');
  });
});

describe('a reply that started before access changed', () => {
  it('is neither painted nor cached after a block', async () => {
    const old = deferred<unknown>();
    mockFetchUserHighlights.mockImplementationOnce(() => old.promise);
    const view = await render(<Ring />); await settle();

    const fresh = deferred<unknown>();
    mockFetchUserHighlights.mockImplementationOnce(() => fresh.promise);
    await act(async () => { invalidateDiscoveryCaches(); }); await settle();
    await act(async () => { old.resolve(visible('private')); }); await settle();
    expect(painted).not.toContain('private');
    await act(async () => { fresh.resolve(nothing); }); await settle();
    expect(view.getByTestId('ring')).toHaveTextContent('none');

    const second = await render(<Ring />); await settle();
    expect(second.getByTestId('ring')).toHaveTextContent('none');
    expect(painted).not.toContain('private');
  });

  it('is not shared with the next account, and does not retire its read', async () => {
    const forA = deferred<unknown>(); const forB = deferred<unknown>();
    mockFetchUserHighlights.mockImplementationOnce(() => forA.promise).mockImplementationOnce(() => forB.promise);
    const a = await render(<Ring />); await settle(); await a.unmount();
    await act(async () => { setDiscoveryViewerFromSession('viewer-b'); });
    const b = await render(<Ring />); await settle();
    expect(mockFetchUserHighlights).toHaveBeenCalledTimes(2);

    await act(async () => { forA.resolve(visible('for-a')); }); await settle();
    // B's own read is still the shared one: a second card must join it.
    const b2 = await render(<Ring />); await settle();
    expect(mockFetchUserHighlights).toHaveBeenCalledTimes(2);
    await act(async () => { forB.resolve(visible('for-b')); }); await settle();
    expect(b.getByTestId('ring')).toHaveTextContent('for-b');
    expect(b2.getByTestId('ring')).toHaveTextContent('for-b');
    expect(painted).not.toContain('for-a');
  });
});

describe('highlight lifetime within a viewer scope', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('removes an expired item while mounted and on the first cached frame, keeping permanent items', async () => {
    mockFetchUserHighlights.mockResolvedValue({ ok: true, data: [
      { ...hl('brief'), expiresAt: new Date(Date.now() + 1000).toISOString() },
      { ...hl('permanent'), expiresAt: null },
    ] });
    const screen = await render(<Ring />); await settle();
    expect(screen.getByTestId('ring')).toHaveTextContent('brief,permanent');
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect(screen.getByTestId('ring')).toHaveTextContent(/^permanent$/);
    await screen.unmount();
    painted.length = 0;
    const again = await render(<Ring />); await settle();
    expect(painted).not.toContain('brief,permanent');
    expect(again.getByTestId('ring')).toHaveTextContent(/^permanent$/);
    expect(mockFetchUserHighlights).toHaveBeenCalledTimes(1);
  });

  it('never paints a late, archived, deleted or invalid item from a delayed response', async () => {
    const pending = deferred<unknown>();
    mockFetchUserHighlights.mockReturnValueOnce(pending.promise);
    const screen = await render(<Ring />); await settle();
    const item = { ...hl('late'), expiresAt: new Date(Date.now() + 1000).toISOString() };
    await act(async () => {
      jest.advanceTimersByTime(1001);
      pending.resolve({ ok: true, data: [item, { ...hl('bad'), expiresAt: 'invalid' },
        { ...hl('gone'), deletedAt: new Date().toISOString() },
        { ...hl('retired'), archivedAt: new Date().toISOString() }, hl('current')] });
    });
    await settle();
    expect(screen.getByTestId('ring')).toHaveTextContent(/^current$/);
    expect(painted.every(frame => frame === 'loading' || frame === 'current')).toBe(true);
  });
});
