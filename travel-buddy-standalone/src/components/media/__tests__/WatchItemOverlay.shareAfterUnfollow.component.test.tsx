/**
 * Following and Share stand side by side in Watch. The answer to an unfollow that comes in while the server is asked about
 * the link makes the first question stale; the press on Share must still end in the share sheet or in a word.
 * The services of the app are real here; only the network, the login SDK and the phone's own sheets are replaced.
 */
import React from 'react';
import { Alert, Share, View } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { WatchItemOverlay } from '../WatchItemOverlay.tsx';
import type { MediaFeedItem } from '../../../types/media.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../../services/apiToken.ts';
import { ANONYMOUS_VIEWER, invalidateDiscoveryCaches, noteDiscoveryViewer, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession } from '../../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive stubs — navigation, insets and the gradient are not part of a share.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
const mockRecord = jest.fn(async (..._args: unknown[]) => ({ ok: true }));
jest.mock('../../../services/mediaInteractions.ts', () => ({
  ...jest.requireActual('../../../services/mediaInteractions.ts'), recordMediaShare: (...args: unknown[]) => mockRecord(...args),
}));

const item = {
  id: 'post-1', videoUrl: 'https://example.com/video.mp4', posterUrl: null, duration: null,
  creator: { id: 'creator', displayName: 'Jane Doe', username: 'janedoe', avatarUrl: null, isFollowing: true },
  caption: 'Hello world!', hashtags: [], place: null, linkedEntity: null, audioLabel: null, likeCount: 0, commentCount: 0, saveCount: 0, likedByMe: false, savedByMe: false,
} as MediaFeedItem;

const realFetch = global.fetch, realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
let checks: Array<(mayShare: boolean) => void>, unfollowed: () => void, share: jest.SpyInstance, said: jest.SpyInstance;
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'login');
  const session = { access_token: observedOwnerAccessToken('me', 'login'), expires_at: Math.floor(Date.now() / 1000) + 3600 };
  _setTestSupabase({ auth: { getSession: async () => ({ data: { session } }) } } as never);
  checks = [];
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    if (String(url).endsWith('/api/posts/post-1?check=share')) {
      return new Promise((resolve) => { checks.push((may) => resolve(reply({ id: 'post-1', canShare: may, canRepost: false }))); });
    }
    if (init?.method === 'DELETE') return new Promise((resolve) => { unfollowed = () => resolve(reply({})); });
    return Promise.resolve(reply({ isFollowing: true, followsYou: false, followersCount: 3, followingCount: 1 }));
  }) as unknown as typeof fetch;
  mockRecord.mockClear();
  share = jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
  said = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => {
  share.mockRestore(); said.mockRestore();
  global.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  _resetTestSupabase(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
});

const titles = () => said.mock.calls.map(([title]) => title);
const shareButton = () => screen.getByRole('button', { name: 'Share' });
const settle = async (step: () => void) => { await act(async () => { step(); await new Promise((r) => setTimeout(r, 0)); }); };
async function pressShare() {
  await render(<WatchItemOverlay item={item} currentUserId="me" isSaved={false} onComment={jest.fn()} onSave={jest.fn()} onMore={jest.fn()}
    stampGroupRef={React.createRef<View>()} stampVisualIsStamped={false} stampVisualCount={0} stampButtonStyle={{}} onStampPress={jest.fn()} />);
  await settle(() => {});
  await settle(() => { void fireEvent.press(screen.getByRole('button', { name: 'Unfollow' })); });
  await settle(() => { void fireEvent.press(shareButton()); });
  expect(checks).toHaveLength(1);
}

it('an unfollow that is answered during the check has the server asked again, and the share sheet opens', async () => {
  await pressShare();
  await settle(() => unfollowed());
  await settle(() => checks[0](true));
  expect(checks).toHaveLength(2);
  expect(share).not.toHaveBeenCalled(); // the first answer may be from before the unfollow
  expect(shareButton()).toBeBusy();
  await settle(() => checks[1](true));
  expect(share.mock.calls).toEqual([[{ message: 'Hello world!', url: expect.stringMatching(/\/posts\/post-1$/) }]]);
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(titles()).toEqual([]);
  expect(shareButton()).not.toBeBusy();
});

it('says so when the post may no longer be shared after the unfollow', async () => {
  await pressShare();
  await settle(() => unfollowed());
  await settle(() => checks[0](true));
  await settle(() => checks[1]?.(false));
  expect(share).not.toHaveBeenCalled();
  expect(titles()).toEqual(['Sharing unavailable']);
});

it('says so when the second answer is overtaken as well, instead of asking on and on', async () => {
  await pressShare();
  await settle(() => unfollowed());
  await settle(() => checks[0](true));
  await settle(invalidateDiscoveryCaches);
  await settle(() => checks[1]?.(true));
  expect(share).not.toHaveBeenCalled();
  expect(titles()).toEqual(['Sharing unavailable']);
  expect(checks).toHaveLength(2);
  expect(shareButton()).not.toBeBusy();
});

it('says so when the login cannot be renewed during the check', async () => {
  await pressShare();
  await settle(() => noteDiscoveryViewer(ANONYMOUS_VIEWER));
  await settle(() => checks[0](true));
  expect(checks).toHaveLength(1);
  expect(share).not.toHaveBeenCalled();
  expect(titles()).toEqual(['Sharing unavailable']);
});

it.each([
  ['signed out', () => { setDiscoveryViewerFromSession(null); emitObservedAuthEvent('SIGNED_OUT', null); }],
  ['signed in anew', () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('me', 'next login')); }],
  ['changed the account', () => { setDiscoveryViewerFromSession('other'); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('other', 'other login')); }],
])('does nothing for somebody who %s during the check', async (_what, happens) => {
  await pressShare();
  await settle(happens);
  await settle(() => checks[0](true));
  expect(checks).toHaveLength(1);
  expect(share).not.toHaveBeenCalled();
  expect(titles()).toEqual([]);
});
