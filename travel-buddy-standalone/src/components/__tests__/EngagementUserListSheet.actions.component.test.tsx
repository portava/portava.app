/**
 * EngagementUserListSheet — Profile and Follow are separate, named actions.
 *
 * Accessibility inventory: A11Y-08 (the row wrapped Follow, so a screen reader
 * met one stop for both actions) and A11Y-12 (the header close button had no
 * name). Mounts the real sheet with synthetic people; services are local spies.
 *
 * Checks:
 *  - each person offers "Open <name>'s profile" and a Follow control as two
 *    separate stops, found by role and name;
 *  - Follow never opens the profile, and opening the profile never follows;
 *    a tap on a pending Follow must not fall through to the row underneath;
 *  - the sheet closes before the deferred navigation runs;
 *  - Follow reports pending, success and failure, restores the previous state
 *    after a refusal, and ignores repeated taps;
 *  - the named close button and the system back gesture only close the sheet.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { EngagementUserListSheet } from '../EngagementUserListSheet.tsx';
import { getLikers, type LikerUser } from '../../services/engagementLikers.ts';
import { followUser, unfollowUser } from '../../services/follows.ts';

// NOTE: intentionally exhaustive — the likers service imports the API token and
// Supabase session, which are unsafe under jest-expo; the sheet reads only getLikers.
jest.mock('../../services/engagementLikers.ts', () => ({ getLikers: jest.fn() }));

// NOTE: intentionally exhaustive — follows.ts imports Supabase/apiToken native
// deps; the sheet calls only followUser and unfollowUser.
jest.mock('../../services/follows.ts', () => ({ followUser: jest.fn(), unfollowUser: jest.fn() }));

// NOTE: intentionally exhaustive — react-native-safe-area-context needs a
// native provider that does not exist under jest.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), dismiss: jest.fn() },
}));

let mockSessionRevision = 0;
jest.mock('../../context/SessionContext.tsx', () => ({
  ...jest.requireActual('../../context/SessionContext.tsx'),
  useSession: () => ({ userId: 'synthetic-viewer', sessionRevision: mockSessionRevision }),
}));

const mockGetLikers = getLikers as jest.Mock;
const mockFollow = followUser as jest.Mock;
const mockUnfollow = unfollowUser as jest.Mock;
const mockPush = router.push as jest.Mock;

const SAM: LikerUser = {
  id: 'synthetic-user-sam', handle: 'samrivera', displayName: 'Sam Rivera', avatarUrl: null,
  isFollowing: false, followsYou: true, likedAt: '2026-12-01T10:00:00.000Z', verified: true,
};
const LEE: LikerUser = {
  id: 'synthetic-user-lee', handle: 'leetravels', displayName: '', avatarUrl: null,
  isFollowing: true, followsYou: false, likedAt: '2026-12-01T10:05:00.000Z',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** The Modal host carries onRequestClose (Android back, iOS escape gesture). */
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

const samFollow = () => screen.getByRole('button', { name: /^(Follow|Unfollow) Sam Rivera/ });
const samProfile = () => screen.getByRole('button', { name: /^Open Sam Rivera's profile/ });

async function open(onClose = jest.fn()) {
  await render(
    <EngagementUserListSheet visible targetType="post_like" targetId="synthetic-post-1" title="Liked by" initialTotal={2} onClose={onClose} />,
  );
  await screen.findByText('Sam Rivera');
  return onClose;
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });

beforeEach(() => {
  mockSessionRevision = 0;
  jest.clearAllMocks();
  mockGetLikers.mockResolvedValue({ users: [SAM, LEE], nextCursor: null, hasMore: false });
});

describe('EngagementUserListSheet — separate Profile and Follow actions', () => {
  it('offers Profile and Follow as two named stops for each person', async () => {
    await open();
    const profile = samProfile();
    const follow = screen.getByRole('button', { name: 'Follow Sam Rivera back' });
    expectSeparateAction(profile);
    expectSeparateAction(follow);
    // The profile stop keeps what the row shows: verified mark, handle and "Follows you".
    expect(profile.props.accessibilityLabel).toBe("Open Sam Rivera's profile, Verified traveler, @samrivera, Follows you");
    // A person without a shared real name is identified by the visible handle only.
    expectSeparateAction(screen.getByRole('button', { name: "Open @leetravels's profile" }));
    expectSeparateAction(screen.getByRole('button', { name: 'Unfollow @leetravels' }));
    // No private identifier reaches a label.
    for (const button of screen.getAllByRole('button')) {
      expect(String(button.props.accessibilityLabel ?? '')).not.toMatch(/synthetic-user/);
    }
  });

  it('visiting a profile never follows anyone and closes before navigating', async () => {
    const onClose = await open();
    await fireEvent(samProfile(), 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/u/samrivera'));
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(mockPush.mock.invocationCallOrder[0]);
    expect(mockFollow).not.toHaveBeenCalled();
    expect(mockUnfollow).not.toHaveBeenCalled();
  });

  it('a touch on the row body still opens the profile through the same path', async () => {
    const onClose = await open();
    await fireEvent.press(screen.getByText('Sam Rivera'));
    expect(onClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/u/samrivera'));
    expect(mockFollow).not.toHaveBeenCalled();
  });

  it('Follow never opens the profile and reports pending, then success', async () => {
    const request = deferred<{ ok: boolean; data: { following: boolean } }>();
    mockFollow.mockReturnValue(request.promise);
    const onClose = await open();
    // The press handler awaits the request, so the press settles only after the response.
    const pressing = fireEvent.press(screen.getByRole('button', { name: 'Follow Sam Rivera back' }));
    await waitFor(() => expect(samFollow().props.accessibilityState).toMatchObject({ busy: true, disabled: true }));
    expect(mockFollow).toHaveBeenCalledWith('synthetic-user-sam');
    // A repeated tap while the request is pending does nothing.
    await fireEvent.press(samFollow());
    expect(mockFollow).toHaveBeenCalledTimes(1);
    await act(async () => { request.resolve({ ok: true, data: { following: true } }); });
    await pressing;
    const done = screen.getByRole('button', { name: 'Unfollow Sam Rivera' });
    expect(done.props.accessibilityState).toMatchObject({ busy: false, disabled: false });
    expect(screen.getAllByText('Following')).toHaveLength(2);
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('a second tap on a pending Follow never falls through to the profile (touch path)', async () => {
    const request = deferred<{ ok: boolean; data: { following: boolean } }>();
    mockFollow.mockReturnValue(request.promise);
    const onClose = await open();
    // The press target that holds the visible "Follow back" text.
    const followTarget = screen.getByText('Follow back').parent!;
    const pressing = fireEvent.press(followTarget);
    await waitFor(() => expect(screen.queryByText('Follow back')).toBeNull());
    await fireEvent.press(followTarget);
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockFollow).toHaveBeenCalledTimes(1);
    await act(async () => { request.resolve({ ok: true, data: { following: true } }); });
    await pressing;
    expect(mockUnfollow).not.toHaveBeenCalled();
  });

  it('restores the previous state after a refused follow or unfollow', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockFollow.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network' });
    await open();
    await fireEvent.press(screen.getByRole('button', { name: 'Follow Sam Rivera back' }));
    await waitFor(() => expect(samFollow().props.accessibilityState).toMatchObject({ busy: false, disabled: false }));
    expect(samFollow().props.accessibilityLabel).toBe('Follow Sam Rivera back');
    expect(screen.getByText('Follow back')).toBeTruthy();
    expect(alert.mock.calls.map((call) => call[0])).toEqual(['Could not follow this person']);

    // After a refusal the control works again (followUser reports failures; it does not throw).
    mockFollow.mockResolvedValueOnce({ ok: true, data: { following: true } });
    await fireEvent.press(samFollow());
    await waitFor(() => expect(samFollow().props.accessibilityLabel).toBe('Unfollow Sam Rivera'));
    expect(mockFollow).toHaveBeenCalledTimes(2);

    const unfollow = deferred<{ ok: boolean; data: null }>();
    mockUnfollow.mockReturnValueOnce(unfollow.promise);
    const unfollowing = fireEvent.press(screen.getByRole('button', { name: 'Unfollow @leetravels' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /(Follow|Unfollow) @leetravels$/ }).props.accessibilityState).toMatchObject({ busy: true }));
    await act(async () => { unfollow.resolve({ ok: false, data: null }); });
    await unfollowing;
    expect(screen.getByRole('button', { name: 'Unfollow @leetravels' }).props.accessibilityState).toMatchObject({ busy: false });
    expect(mockUnfollow).toHaveBeenCalledWith('synthetic-user-lee');
    expect(mockPush).not.toHaveBeenCalled();
    expect(alert.mock.calls.map((call) => call[0])).toEqual(['Could not follow this person', 'Could not unfollow this person']);
    alert.mockRestore();
  });

  it('the named close button and the back gesture only close the sheet', async () => {
    const onClose = await open();
    const close = screen.getByRole('button', { name: 'Close list' });
    expectSeparateAction(close);
    await fireEvent.press(close);
    expect(onClose).toHaveBeenCalledTimes(1);
    await fireEvent(modalHost(), 'requestClose');
    expect(onClose).toHaveBeenCalledTimes(2);
    await settle();
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockFollow).not.toHaveBeenCalled();
    expect(mockUnfollow).not.toHaveBeenCalled();
  });
});

it.each([
  ['shows no name', 'samrivera', '@samrivera'],
  ['has deleted the account', `deleted_${'a'.repeat(32)}`, 'Traveler'],
])('does not take the handle for a name when somebody %s', async (_who, handle, shown) => {
  mockGetLikers.mockResolvedValueOnce({ users: [{ ...SAM, handle, displayName: handle, isPrivate: false }], nextCursor: null, hasMore: false });
  await render(<EngagementUserListSheet visible targetType="post_like" targetId="item" onClose={() => {}} />);
  expect(await screen.findByText(shown)).toBeTruthy();
  expect(screen.queryByText(handle)).toBeNull();
  expect(screen.getByRole('button', { name: `Follow ${shown} back` })).toBeTruthy();
});

it.each([
  ['outgoing_pending', 'Requested', 'Request sent to @samrivera'],
  ['friends', 'Friends', 'Friends with @samrivera'],
])('reflects the private-profile receipt %s without claiming a follow', async (status, text, label) => {
  mockGetLikers.mockResolvedValueOnce({ users: [{ ...SAM, displayName: SAM.handle, isPrivate: true }], nextCursor: null, hasMore: false });
  mockFollow.mockResolvedValueOnce({ ok: true, data: { following: false, userId: SAM.id, friendRequest: true, status } });
  const onClose = jest.fn();
  await render(<EngagementUserListSheet visible targetType="post_like" targetId="item" onClose={onClose} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Request to connect with @samrivera' }));
  expect(screen.getByText(text)).toBeTruthy();
  const sent = screen.getByRole('button', { name: label });
  expect(sent.props.accessibilityState).toMatchObject({ disabled: true, busy: false });
  await fireEvent.press(sent);
  expect(mockFollow).toHaveBeenCalledTimes(1);
  expect(mockUnfollow).not.toHaveBeenCalled();
  expect(screen.queryByText('Following')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
});

it('preserves a pending request loaded from the owner', async () => {
  mockGetLikers.mockResolvedValueOnce({ users: [{ ...SAM, displayName: SAM.handle, isPrivate: true, isRequestSent: true }], nextCursor: null, hasMore: false });
  await render(<EngagementUserListSheet visible targetType="post_like" targetId="item" onClose={jest.fn()} />);
  await fireEvent.press(await screen.findByText('Requested'));
  expect(mockFollow).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
});

it.each([
  { following: false, userId: SAM.id, friendRequest: true, status: 'outgoing_pending' },
  { following: true, userId: LEE.id },
  {},
])('a success envelope alone cannot claim a follow for this person (%j)', async data => {
  mockFollow.mockResolvedValueOnce({ ok: true, data });
  await open();
  await fireEvent.press(samFollow());
  expect(screen.queryByRole('button', { name: 'Unfollow Sam Rivera' })).toBeNull();
  if ('friendRequest' in data) expect(screen.getByText('Requested')).toBeTruthy();
  else expect(screen.getByText('Follow back')).toBeTruthy();
});

it('does not allow a delayed page for an earlier post to replace this list', async () => {
  const stale = deferred<{ users: LikerUser[]; nextCursor: null; hasMore: false }>();
  mockGetLikers.mockReturnValueOnce(stale.promise);
  mockGetLikers.mockResolvedValueOnce({ users: [LEE], nextCursor: null, hasMore: false });
  const sheet = (id: string) => <EngagementUserListSheet visible targetType="post_like" targetId={id} onClose={jest.fn()} />;
  await render(sheet('prior'));
  await waitFor(() => expect(mockGetLikers).toHaveBeenCalledTimes(1));
  await screen.rerender(sheet('current'));
  await screen.findByText('@leetravels');
  await act(async () => { stale.resolve({ users: [SAM], nextCursor: null, hasMore: false }); });
  expect(screen.queryByText('Sam Rivera')).toBeNull();
  expect(screen.getByText('@leetravels')).toBeTruthy();
});

it('replaces an outstanding list read when the same viewer signs in again', async () => {
  const old = deferred<{ users: LikerUser[]; nextCursor: null; hasMore: false }>();
  mockGetLikers.mockReturnValueOnce(old.promise);
  mockGetLikers.mockResolvedValueOnce({ users: [LEE], nextCursor: null, hasMore: false });
  const sheet = () => <EngagementUserListSheet visible targetType="post_like" targetId="item" onClose={jest.fn()} />;
  await render(sheet());
  await waitFor(() => expect(mockGetLikers).toHaveBeenCalledTimes(1));
  mockSessionRevision++;
  await screen.rerender(sheet());
  await screen.findByText('@leetravels');
  await act(async () => { old.resolve({ users: [SAM], nextCursor: null, hasMore: false }); });
  expect(screen.queryByText('Sam Rivera')).toBeNull();
  expect(screen.getByText('@leetravels')).toBeTruthy();
});
