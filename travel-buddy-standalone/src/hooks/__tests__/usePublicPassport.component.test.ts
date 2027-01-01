/**
 * usePublicPassport — reload() refresh coverage.
 *
 * Task 3272 added `reload()` to support pull-to-refresh on the public
 * profile screen (see app/u/__tests__/publicProfile.pullToRefresh.component.test.tsx
 * for the screen-level wiring). This file covers the hook itself: does
 * calling reload() actually re-invoke the passport + postcards services,
 * in the right order, without silently dropping data on partial failures?
 *
 * NOTE: named `.component.test.ts` (not `.test.ts`) so it is actually
 * picked up — `pnpm test` (node:test) cannot render React hooks, and Jest's
 * `test:component` script filters on the `.component.test.` pattern.
 *
 * Coverage (per task spec):
 *   1. Successful reload — both getPublicPassport and getPublicPostcards
 *      are re-invoked, and profile/postcards state is refreshed.
 *   2. Reload after a partial fetch error (postcards fetch fails on the
 *      second call) — the postcards service is still called, and its
 *      failure does not wipe out the freshly-reloaded profile.
 *   3. Reload while the profile is private — the sentinel branch runs
 *      again on refresh and postcards is never called for a private
 *      profile, on either the initial load or reload.
 *   4. reload() does not reset state to the blank loading placeholder —
 *      existing content stays visible while the refetch is in flight
 *      (this is the whole point of pull-to-refresh).
 *   5. A reload that nobody answers takes nothing away and says so
 *      (notRefreshed), for the same viewer and the same person only.
 *
 * Run: pnpm --dir travel-buddy-standalone run test:component -- --testPathPattern=usePublicPassport
 */

import { renderHook, act, waitFor, cleanup } from '@testing-library/react-native';
import { invalidateDiscoveryCaches, noteDiscoveryViewer, setDiscoveryViewerFromSession, _resetDiscoveryViewerScopeForTests } from '../../services/discoveryViewerScope.ts';
import { usePublicPassport } from '../usePublicPassport.ts';

const mockGetPublicPassport = jest.fn();
const mockGetPublicPostcards = jest.fn();

// NOTE: intentionally exhaustive — the real module imports Supabase / network.
jest.mock('../../services/profile.ts', () => ({
  getPublicPassport: (...args: unknown[]) => mockGetPublicPassport(...args),
  getPublicPostcards: (...args: unknown[]) => mockGetPublicPostcards(...args),
}));

const PROFILE_A = { id: 'user-1', handle: 'traveler42', displayName: 'Traveler 42', stampsEarned: 5 } as any;
const PROFILE_A_REFRESHED = { id: 'user-1', handle: 'traveler42', displayName: 'Traveler 42', stampsEarned: 9 } as any;

const POSTCARDS_A = [{ id: 'pc-1' }] as any;
const POSTCARDS_A_REFRESHED = [{ id: 'pc-1' }, { id: 'pc-2' }] as any;

describe('usePublicPassport — reload() refresh coverage', () => {
  beforeEach(() => {
    // resetAllMocks (not clearAllMocks) — mockResolvedValueOnce queues must
    // not bleed between tests; clearAllMocks only wipes call history, not
    // queued "once" implementations.
    jest.resetAllMocks();
  });

  afterEach(async () => {
    await act(async () => {});
    await cleanup();
  });

  it('reload() re-invokes both passport and postcards services and refreshes state', async () => {
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A });
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: true, data: POSTCARDS_A, sentinel: undefined });

    const { result, rerender } = await renderHook((u: string) => usePublicPassport(u), { initialProps: 'traveler42' });

    await waitFor(() => {
      expect(result.current.profile).toEqual(PROFILE_A);
      expect(result.current.postcards).toEqual(POSTCARDS_A);
    });

    expect(mockGetPublicPassport).toHaveBeenCalledTimes(1);
    expect(mockGetPublicPostcards).toHaveBeenCalledTimes(1);

    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A_REFRESHED });
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: true, data: POSTCARDS_A_REFRESHED, sentinel: undefined });

    await act(async () => { result.current.reload(); });
    await rerender('traveler42');

    await waitFor(() => {
      expect(mockGetPublicPassport).toHaveBeenCalledTimes(2);
      expect(mockGetPublicPostcards).toHaveBeenCalledTimes(2);
    });

    await waitFor(() => {
      expect(result.current.profile).toEqual(PROFILE_A_REFRESHED);
      expect(result.current.postcards).toEqual(POSTCARDS_A_REFRESHED);
    });

    // Both services must have been called with the same username on reload.
    expect(mockGetPublicPassport).toHaveBeenNthCalledWith(2, 'traveler42');
    expect(mockGetPublicPostcards).toHaveBeenNthCalledWith(2, 'traveler42');
  });

  it('reload() does not reset to the blank loading placeholder — content stays visible during refetch', async () => {
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A });
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: true, data: POSTCARDS_A, sentinel: undefined });

    const { result, rerender } = await renderHook((u: string) => usePublicPassport(u), { initialProps: 'traveler42' });

    await waitFor(() => {
      expect(result.current.profile).toEqual(PROFILE_A);
      expect(result.current.loading).toBe(false);
    });

    // Second fetch hangs — never resolves during this assertion window.
    let resolvePassport!: (v: unknown) => void;
    mockGetPublicPassport.mockReturnValueOnce(new Promise((resolve) => { resolvePassport = resolve; }));
    // Queued for when the hanging passport fetch above eventually resolves
    // and the effect proceeds to fetch postcards.
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: true, data: POSTCARDS_A_REFRESHED, sentinel: undefined });

    await act(async () => { result.current.reload(); });
    await rerender('traveler42');

    // While the refetch is in flight, existing profile/postcards must remain
    // visible and `loading` must NOT flip back to true (unlike a cold mount).
    expect(result.current.profile).toEqual(PROFILE_A);
    expect(result.current.postcards).toEqual(POSTCARDS_A);
    expect(result.current.loading).toBe(false);

    // Let the hanging fetch resolve and fully settle so no pending promise
    // leaks into the next test (which would corrupt its render).
    resolvePassport({ ok: true, data: PROFILE_A_REFRESHED });
    await waitFor(() => {
      expect(result.current.profile).toEqual(PROFILE_A_REFRESHED);
      expect(result.current.postcards).toEqual(POSTCARDS_A_REFRESHED);
    });
  });

  it('reload() after a postcards-fetch error keeps the refreshed profile — does not silently drop it', async () => {
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A });
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: true, data: POSTCARDS_A, sentinel: undefined });

    const { result, rerender } = await renderHook((u: string) => usePublicPassport(u), { initialProps: 'traveler42' });

    await waitFor(() => {
      expect(result.current.profile).toEqual(PROFILE_A);
    });

    // Reload: passport succeeds with fresh data, but the postcards fetch
    // itself fails outright (ok: false) — a partial failure.
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A_REFRESHED });
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'db_error' });

    await act(async () => { result.current.reload(); });
    await rerender('traveler42');

    await waitFor(() => {
      expect(mockGetPublicPostcards).toHaveBeenCalledTimes(2);
    });

    await waitFor(() => {
      // Profile refresh must not be silently dropped by the postcards failure.
      expect(result.current.profile).toEqual(PROFILE_A_REFRESHED);
    });

    // Postcards service was invoked (not skipped) even though it failed —
    // its failure clears stale postcards rather than leaving them stuck, and
    // says the wall did not load (an empty wall would read as "no postcards").
    expect(result.current.postcards).toEqual([]);
    expect(result.current.postcardSentinel).toBe('load_failed');
    // A postcards-only failure must not surface as a page-level error.
    expect(result.current.error).toBeNull();
  });

  it('"Try again" on a wall that did not load: it says that it reads, and without a connection the open passport stays', async () => {
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A });
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'db_error' });
    const { result } = await renderHook((u: string) => usePublicPassport(u), { initialProps: 'traveler42' });
    await waitFor(() => expect(result.current.postcardSentinel).toBe('load_failed'));

    let answer!: (v: unknown) => void;
    mockGetPublicPassport.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await act(async () => { result.current.reload(); });
    expect(result.current).toMatchObject({ profile: PROFILE_A, postcardSentinel: null, postcardsLoading: true });
    await act(async () => { answer({ ok: false, data: null, errorKind: 'network_unreachable' }); });
    expect(result.current).toMatchObject({ profile: PROFILE_A, postcardSentinel: 'load_failed', postcardsLoading: false, error: null });

    // Anything the server itself said still takes the page away.
    mockGetPublicPassport.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'db_error' });
    await act(async () => { result.current.reload(); });
    await waitFor(() => expect(result.current).toMatchObject({ profile: null, postcardsLoading: false, error: 'Failed to load passport' }));
  });

  it('"Try again" on a wall takes everything away from somebody who was blocked meanwhile', async () => {
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A });
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'db_error' });
    const { result } = await renderHook((u: string) => usePublicPassport(u), { initialProps: 'traveler42' });
    await waitFor(() => expect(result.current.postcardSentinel).toBe('load_failed'));
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: { blocked: true } });
    await act(async () => { result.current.reload(); });
    await waitFor(() => expect(result.current).toMatchObject({ profile: null, isBlocked: true, postcardsLoading: false }));
  });

  it('without a connection a refresh of a passport whose wall was there keeps both, and still says so', async () => {
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A });
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: true, data: POSTCARDS_A, sentinel: undefined });
    const { result } = await renderHook((u: string) => usePublicPassport(u), { initialProps: 'traveler42' });
    await waitFor(() => expect(result.current.postcards).toEqual(POSTCARDS_A));
    mockGetPublicPassport.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' });
    await act(async () => { result.current.reload(); });
    await waitFor(() => expect(result.current.notRefreshed).toBe(true));
    expect(result.current).toMatchObject({ profile: PROFILE_A, postcards: POSTCARDS_A, postcardSentinel: null, postcardsLoading: false, loading: false, reading: false, error: null });
  });

  it('reload() while private re-runs the private sentinel branch and never calls postcards', async () => {
    const PRIVATE_SENTINEL = {
      visibility: 'private',
      id: 'user-2',
      username: 'lockeddown',
      displayName: 'Locked Down',
      avatarUrl: null,
      is_friend: false,
      friend_request_pending: false,
    };

    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PRIVATE_SENTINEL });

    const { result, rerender } = await renderHook((u: string) => usePublicPassport(u), { initialProps: 'lockeddown' });

    await waitFor(() => {
      expect(result.current.isPrivate).toBe(true);
      expect(result.current.previewProfile?.id).toBe('user-2');
    });

    expect(mockGetPublicPostcards).not.toHaveBeenCalled();

    // Reload: server still reports private, but with an updated pending flag
    // (e.g. viewer just sent a friend request from another screen).
    mockGetPublicPassport.mockResolvedValueOnce({
      ok: true,
      data: { ...PRIVATE_SENTINEL, friend_request_pending: true },
    });

    await act(async () => { result.current.reload(); });
    await rerender('lockeddown');

    await waitFor(() => {
      expect(mockGetPublicPassport).toHaveBeenCalledTimes(2);
    });

    await waitFor(() => {
      expect(result.current.friendRequestPending).toBe(true);
    });

    expect(result.current.isPrivate).toBe(true);
    // Postcards must never be fetched for a private profile, on initial load
    // or on reload — the sentinel branch returns before that call.
    expect(mockGetPublicPostcards).not.toHaveBeenCalled();
  });

  it.each([
    { unavailable: true },
    { blocked: true, targetId: 'user-1' },
    { visibility: 'private', id: 'user-1', username: 'traveler42' },
    null,
  ])('retires the previously visible profile and postcards after a withdrawal %j', async result => {
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A })
      .mockResolvedValueOnce({ ok: !!result, data: result });
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: true, data: POSTCARDS_A });
    const view = await renderHook(() => usePublicPassport('traveler42'));
    await waitFor(() => expect(view.result.current.postcards).toHaveLength(1));
    await act(async () => { view.result.current.reload(); });
    expect(view.result.current.profile).toBeNull();
    expect(view.result.current.postcards).toEqual([]);
    expect(mockGetPublicPostcards).toHaveBeenCalledTimes(1);
  });

  it('says that the postcards are still being read, so that nobody is told there are none', async () => {
    let finish!: (result: unknown) => void;
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A });
    mockGetPublicPostcards.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const view = await renderHook(() => usePublicPassport('traveler42'));
    await waitFor(() => expect(view.result.current.profile).toEqual(PROFILE_A));
    expect(view.result.current).toMatchObject({ loading: false, postcardsLoading: true, postcards: [] });
    await act(async () => { finish({ ok: true, data: [] }); });
    expect(view.result.current).toMatchObject({ postcardsLoading: false, postcards: [], postcardSentinel: null });
  });

  it('is done reading when the postcards could not be read', async () => {
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A });
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'db_error' });
    const view = await renderHook(() => usePublicPassport('traveler42'));
    await waitFor(() => expect(view.result.current.postcardSentinel).toBe('load_failed'));
    expect(view.result.current.postcardsLoading).toBe(false);
  });

  it('discards a delayed postcard response after access changed', async () => {
    let finish!: (result: unknown) => void;
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A })
      .mockResolvedValueOnce({ ok: true, data: { blocked: true } });
    mockGetPublicPostcards.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const view = await renderHook(() => usePublicPassport('traveler42'));
    await waitFor(() => expect(mockGetPublicPostcards).toHaveBeenCalledTimes(1));
    await act(async () => { invalidateDiscoveryCaches(); });
    await act(async () => { finish({ ok: true, data: POSTCARDS_A }); });
    expect(view.result.current.profile).toBeNull();
    expect(view.result.current.postcards).toEqual([]);
    expect(view.result.current.isBlocked).toBe(true);
  });
});

describe('usePublicPassport — a refresh that nobody answers', () => {
  const NO_ANSWER = { ok: false, data: null, errorKind: 'network_unreachable' };
  const BROKEN = { ok: false, data: null, errorKind: 'db_error', message: 'API 503' };
  const open = async (first: unknown = { ok: true, data: PROFILE_A }, name = 'traveler42') => {
    mockGetPublicPassport.mockResolvedValueOnce(first);
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: true, data: POSTCARDS_A });
    const view = await renderHook((u: string) => usePublicPassport(u), { initialProps: name });
    await waitFor(() => expect(view.result.current).toMatchObject({ loading: false, postcardsLoading: false }));
    return view;
  };
  type View = Awaited<ReturnType<typeof open>>;
  const again = (view: View) => act(async () => { view.result.current.reload(); });

  beforeEach(() => { jest.resetAllMocks(); });
  afterEach(async () => { await act(async () => {}); await cleanup(); });

  it.each([
    ['no connection', NO_ANSWER],
    ['no answer in time', { ok: false, data: null, errorKind: 'db_error', message: 'Request timed out. Try again.' }],
    ['no token to ask with', { ok: false, data: null, errorKind: 'db_error', message: 'Sign in again to continue.' }],
  ])('%s: the passport and its postcards stay', async (_why, answer) => {
    const view = await open();
    mockGetPublicPassport.mockResolvedValueOnce(answer);
    await again(view);
    expect(view.result.current).toMatchObject({ profile: PROFILE_A, postcards: POSTCARDS_A, notRefreshed: true, reading: false, error: null });
    // The next answer is the newest word again.
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A_REFRESHED });
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: true, data: POSTCARDS_A_REFRESHED });
    await again(view);
    expect(view.result.current).toMatchObject({ profile: PROFILE_A_REFRESHED, postcards: POSTCARDS_A_REFRESHED, notRefreshed: false });
  });

  it('the locked page of a private person stays too', async () => {
    const view = await open({ ok: true, data: { visibility: 'private', id: 'user-2', username: 'lockeddown', friend_request_pending: true } }, 'lockeddown');
    mockGetPublicPassport.mockResolvedValueOnce(NO_ANSWER);
    await again(view);
    expect(view.result.current).toMatchObject({ isPrivate: true, friendRequestPending: true, previewProfile: { id: 'user-2' }, notRefreshed: true, error: null });
  });

  it.each([[{ blocked: true, targetId: 'user-1' }, 'isBlocked'], [{ unavailable: true }, 'notFound']] as const)('a closed page stays closed: %j', async (closed, state) => {
    const view = await open({ ok: true, data: closed });
    mockGetPublicPassport.mockResolvedValueOnce(NO_ANSWER);
    await again(view);
    expect(view.result.current).toMatchObject({ [state]: true, profile: null, error: null });
  });

  it('a page that never was there says that it did not load, also the second time', async () => {
    const view = await open(NO_ANSWER);
    expect(view.result.current).toMatchObject({ profile: null, error: 'Failed to load passport' });
    mockGetPublicPassport.mockResolvedValueOnce(NO_ANSWER);
    await again(view);
    expect(view.result.current).toMatchObject({ profile: null, error: 'Failed to load passport', notRefreshed: false });
  });

  it('postcards that were there stay while they are read again, and when only they get no answer', async () => {
    const view = await open();
    let finish!: (answer: unknown) => void;
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A_REFRESHED });
    mockGetPublicPostcards.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await again(view);
    expect(view.result.current).toMatchObject({ profile: PROFILE_A_REFRESHED, postcards: POSTCARDS_A, postcardsLoading: false });
    await act(async () => { finish(NO_ANSWER); });
    expect(view.result.current).toMatchObject({ postcards: POSTCARDS_A, postcardSentinel: null, notRefreshed: true });
  });

  it('postcards that the server has closed meanwhile go', async () => {
    const view = await open();
    mockGetPublicPassport.mockResolvedValueOnce({ ok: true, data: PROFILE_A });
    mockGetPublicPostcards.mockResolvedValueOnce({ ok: true, data: [], sentinel: 'blocked' });
    await again(view);
    expect(view.result.current).toMatchObject({ postcards: [], postcardSentinel: 'blocked' });
  });

  it('CONTROL: a server that answered still takes the page away', async () => {
    const view = await open();
    mockGetPublicPassport.mockResolvedValueOnce(BROKEN);
    await again(view);
    expect(view.result.current).toMatchObject({ profile: null, postcards: [], error: 'Failed to load passport', notRefreshed: false });
  });

  it('CONTROL: another person, or a block, is no refresh: nothing of the earlier page stays', async () => {
    const view = await open();
    mockGetPublicPassport.mockResolvedValue(NO_ANSWER);
    await view.rerender('somebody-else');
    expect(view.result.current).toMatchObject({ profile: null, postcards: [], error: 'Failed to load passport' });
    await view.unmount();

    const second = await open();
    mockGetPublicPassport.mockResolvedValue(NO_ANSWER);
    await act(async () => { invalidateDiscoveryCaches(); });
    expect(second.result.current).toMatchObject({ profile: null, postcards: [], error: 'Failed to load passport' });
  });

  it('a friend is told as one also with the full profile, which is what a friend gets of a private person', async () => {
    const view = await open({ ok: true, data: { ...PROFILE_A, viewer: { is_friend: true } } });
    expect(view.result.current).toMatchObject({ isFriend: true, isPrivate: false });
    await view.unmount();
    expect((await open()).result.current.isFriend).toBe(false);
  });

  describe('when the token could not be renewed, so that Discovery is anonymous for the same login', () => {
    const observer = Symbol.for('portava.messagingOwnerRequest.observer');
    const world = globalThis as typeof globalThis & { [observer]?: unknown };
    let before: unknown;
    const login = (ownerId: string | null) => { world[observer] = { active: true, observed: true, revision: 1, identity: ownerId ? { ownerId, sessionId: 's' } : null }; };
    beforeEach(() => { before = world[observer]; login('me'); setDiscoveryViewerFromSession('me'); });
    afterEach(async () => { await cleanup(); _resetDiscoveryViewerScopeForTests(); world[observer] = before; });
    const anonymous = () => act(async () => { noteDiscoveryViewer('anon'); });

    it('what stands stays, and is not even asked for again', async () => {
      const view = await open();
      await anonymous();
      expect(view.result.current).toMatchObject({ profile: PROFILE_A, postcards: POSTCARDS_A });
      expect(mockGetPublicPassport).toHaveBeenCalledTimes(1);
      mockGetPublicPassport.mockResolvedValueOnce(NO_ANSWER);
      await again(view);
      expect(view.result.current).toMatchObject({ profile: PROFILE_A, postcards: POSTCARDS_A, notRefreshed: true });
    });

    it('when the login works again it is read from the beginning', async () => {
      const view = await open();
      await anonymous();
      let answer!: (value: unknown) => void;
      mockGetPublicPassport.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
      await act(async () => { setDiscoveryViewerFromSession('me'); });
      expect(view.result.current).toMatchObject({ profile: null, loading: true });
      await act(async () => { answer({ ok: true, data: { blocked: true } }); });
      expect(view.result.current).toMatchObject({ profile: null, isBlocked: true });
    });

    it.each([
      ['a block after it', async () => { await anonymous(); await act(async () => { invalidateDiscoveryCaches(); }); }],
      ['a block in the same moment', () => act(async () => { invalidateDiscoveryCaches(); noteDiscoveryViewer('anon'); })],
      ['another account', async () => { await anonymous(); await act(async () => { login('other'); setDiscoveryViewerFromSession('other'); }); }],
      ['a login that has ended', () => act(async () => { login(null); noteDiscoveryViewer('anon'); })],
    ])('CONTROL: %s empties the page', async (_what, step) => {
      const view = await open();
      mockGetPublicPassport.mockResolvedValue(NO_ANSWER);
      await step();
      expect(view.result.current).toMatchObject({ profile: null, postcards: [], error: 'Failed to load passport' });
    });
  });
});
