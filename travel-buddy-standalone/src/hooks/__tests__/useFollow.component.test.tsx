/**
 * useFollow — what a page may say after a tap on "Follow".
 * A private account hides its numbers (the server sends null) and turns a follow into a friend request.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';

const mockStatus = jest.fn<(id: string) => Promise<unknown>>();
const mockFollow = jest.fn<(id: string) => Promise<unknown>>();
const mockUnfollow = jest.fn<(id: string) => Promise<unknown>>();
jest.mock('../../services/follows.ts', () => ({
  ...(jest.requireActual('../../services/follows.ts') as object),
  getFollowStatus: (id: string) => mockStatus(id),
  followUser: (id: string) => mockFollow(id),
  unfollowUser: (id: string) => mockUnfollow(id),
}));

import { useFollow } from '../useFollow.ts';

const status = (over: object = {}) => ({ ok: true, data: { userId: 'p', isFollowing: false, followsYou: false, followersCount: 7, followingCount: 2, ...over } });
let said: ReturnType<typeof jest.spyOn>;
beforeEach(() => { jest.clearAllMocks(); said = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => { said.mockRestore(); });

async function opened(over?: object) {
  mockStatus.mockResolvedValue(status(over));
  const view = await renderHook(() => useFollow('p'));
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  return view.result;
}

describe('useFollow', () => {
  it('follows, counts one more, and says nothing extra', async () => {
    const hook = await opened();
    mockFollow.mockResolvedValue({ ok: true, data: { following: true, userId: 'p' } });
    let ok = false;
    await act(async () => { ok = await hook.current.toggle(); });
    expect([ok, hook.current.isFollowing, hook.current.followersCount]).toEqual([true, true, 8]);
    expect(said).not.toHaveBeenCalled();
  });

  it('keeps a hidden number hidden, before and after the follow', async () => {
    const hook = await opened({ followersCount: null, followingCount: null });
    expect(hook.current.followersCount).toBeNull();
    mockFollow.mockResolvedValue({ ok: true, data: { following: true, userId: 'p' } });
    await act(async () => { await hook.current.toggle(); });
    expect(hook.current.followersCount).toBeNull();
  });

  it.each([['outgoing_pending', 'Friend request sent'], ['friends', 'You are friends now']])('a private account (%s) is not "Following"', async (state, title) => {
    const hook = await opened();
    mockFollow.mockResolvedValue({ ok: true, data: { following: false, userId: 'p', friendRequest: true, status: state } });
    let ok = true;
    await act(async () => { ok = await hook.current.toggle(); });
    expect([ok, hook.current.isFollowing, hook.current.followersCount, hook.current.toggling]).toEqual([false, false, 7, false]);
    expect(said).toHaveBeenCalledWith(title, expect.any(String));
  });

  it('a refused follow or unfollow goes back and says so', async () => {
    const hook = await opened();
    mockFollow.mockResolvedValue({ ok: false, data: null, errorKind: 'network_unreachable' });
    await act(async () => { await hook.current.toggle(); });
    expect([hook.current.isFollowing, hook.current.followersCount]).toEqual([false, 7]);
    expect(said).toHaveBeenLastCalledWith('Could not follow', expect.any(String));
    const other = await opened({ isFollowing: true });
    mockUnfollow.mockResolvedValue({ ok: false, data: null });
    await act(async () => { await other.current.toggle(); });
    expect([other.current.isFollowing, other.current.followersCount]).toEqual([true, 7]);
    expect(said).toHaveBeenLastCalledWith('Could not unfollow', expect.any(String));
  });

  it('a status that could not be read shows no number', async () => {
    mockStatus.mockResolvedValue({ ok: false, data: null });
    const view = await renderHook(() => useFollow('p'));
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    expect(view.result.current.followersCount).toBeNull();
  });
});
