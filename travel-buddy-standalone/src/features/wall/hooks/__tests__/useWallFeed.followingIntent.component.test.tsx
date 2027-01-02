/**
 * useWallFeed — a session-intent steer is For You only (Wall spec §5/§17 / TABLE 1).
 *
 * Following is the strict-chronology trust anchor: a relevance steer must never
 * touch it. The hook used to send `sessionIntent` in BOTH modes. These tests
 * prove that (a) For You forwards the steer, (b) Following forwards null instead,
 * and (c) changing the steer while in Following does NOT restart the Following
 * session (no new fetch), so the trust anchor is never re-ordered.
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useWallFeed } from '../useWallFeed.ts';
import { fetchWall } from '../../services/wallApi.ts';
import type { FetchWallResult } from '../../services/wallApi.ts';
import type { WallMode } from '../../types/wallProjection.ts';

// NOTE: intentional stub — wallApi imports the native supabase client + the API
// token seam at module load. fetchWall is the only member useWallFeed touches and
// is the seam under test, so this exhaustive factory is complete.
jest.mock('../../services/wallApi', () => ({
  fetchWall: jest.fn(),
}));

const fetchWallMock = jest.mocked(fetchWall);

function okResult(mode: WallMode): FetchWallResult {
  return {
    ok: true,
    degraded: false,
    data: {
      mode,
      liveForYou: [],
      items: [],
      caughtUp: false,
      generatedAt: '2026-01-01T00:00:00.000Z',
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  fetchWallMock.mockImplementation((args: { mode: WallMode }) => Promise.resolve(okResult(args.mode)));
});

describe('useWallFeed — intent steer is For You only', () => {
  it('For You forwards the session intent', async () => {
    await renderHook(() => useWallFeed('for_you', 'museums'));
    await waitFor(() => expect(fetchWallMock).toHaveBeenCalledTimes(1));
    expect(fetchWallMock).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'for_you', sessionIntent: 'museums' }),
    );
  });

  it('Following sends null instead of the steer', async () => {
    await renderHook(() => useWallFeed('following', 'museums'));
    await waitFor(() => expect(fetchWallMock).toHaveBeenCalledTimes(1));
    expect(fetchWallMock).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'following', sessionIntent: null }),
    );
  });

  it('changing the steer while in Following does not restart the session', async () => {
    const { rerender } = await renderHook(
      ({ intent }: { intent: string }) => useWallFeed('following', intent),
      { initialProps: { intent: 'museums' } },
    );
    await waitFor(() => expect(fetchWallMock).toHaveBeenCalledTimes(1));

    // A new steer in Following resolves to the same effective value (null), so no
    // new session/fetch is started — the trust anchor is never re-ordered.
    await rerender({ intent: 'nightlife' });
    expect(fetchWallMock).toHaveBeenCalledTimes(1);
  });
});

describe('returning from a Roam detail', () => {
  const page = (ids: string[], nextCursor?: string): FetchWallResult => ({
    ok: true,
    degraded: false,
    data: {
      mode: 'following',
      liveForYou: [],
      items: ids.map((id) => ({
        canonicalObjectId: id,
        projectionId: id,
        objectType: 'shared_moment',
        publishedAt: '2026-01-01T00:00:00Z',
        visibility: 'public',
        actions: [],
      })),
      generatedAt: '2026-01-01T00:00:00Z',
      resumeCursor: 'signed-start',
      nextCursor,
    },
  });
  it('walks the signed session again before revealing the previously loaded pages', async () => {
    fetchWallMock
      .mockResolvedValueOnce(page(['old', 'revoked'], 'old-next'))
      .mockResolvedValueOnce(page(['later']))
      .mockResolvedValueOnce(page(['old', 'later'], 'new-next'))
      .mockResolvedValueOnce(page(['last']));
    const { result, rerender } = await renderHook(
      ({ visible }: { visible: boolean }) => useWallFeed('following', null, visible),
      { initialProps: { visible: true } },
    );
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    await act(async () => result.current.loadMore());
    await waitFor(() => expect(result.current.items).toHaveLength(3));
    await act(async () => rerender({ visible: false }));
    expect(result.current.restoring).toBe(true);
    await act(async () => rerender({ visible: true }));
    await waitFor(() => expect(result.current.restoring).toBe(false));
    expect(result.current.items.map((p) => p.canonicalObjectId)).toEqual([
      'old',
      'later',
      'last',
    ]);
    expect(fetchWallMock.mock.calls.map(([arg]) => arg.cursor)).toEqual([
      null,
      'old-next',
      'signed-start',
      'new-next',
    ]);
  });
  it('withdraws previously shown content when current access cannot be checked', async () => {
    fetchWallMock
      .mockResolvedValueOnce(page(['restricted']))
      .mockResolvedValueOnce({ ok: false, error: 'unavailable' });
    const { result, rerender } = await renderHook(
      ({ visible }: { visible: boolean }) => useWallFeed('following', null, visible),
      { initialProps: { visible: true } },
    );
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    await act(async () => rerender({ visible: false }));
    await act(async () => rerender({ visible: true }));
    await waitFor(() => expect(result.current.items).toHaveLength(0));
    expect(result.current.error).toBe('unavailable');
  });
});
