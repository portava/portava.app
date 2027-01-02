/**
 * What is pressed in the share menu is done after the sheet has closed and the server was asked. An unfollow, block or mute
 * answered meanwhile only makes that question stale: the press must still end in its action or in a word.
 * The check of the post is real; the network, the login SDK and the phone's own sheets are replaced.
 */
import React from 'react';
import { Alert, Platform, Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { act, fireEvent, render } from '@testing-library/react-native';
import { ShareSheet } from '../ShareSheet.tsx';
import { _resetTestSupabase, _setTestSupabase } from '../../services/apiToken.ts';
import { unfollowUser } from '../../services/follows.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

const mockModal = jest.fn();
// NOTE: a native modal is not dismissed in Jest: the test reports it.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const Modal = (props: any) => { mockModal(props); return props.visible ? require('react').createElement(actual.View, null, props.children) : null; };
  return new Proxy(actual, { get: (target, property, receiver) => (property === 'Modal' ? Modal : Reflect.get(target, property, receiver)) });
});
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive stubs — the native parts are asserted at their boundary.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me' }) }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

const realFetch = global.fetch, realBase = process.env.EXPO_PUBLIC_API_BASE_URL, realOS = Platform.OS;
const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const UUID = '11111111-1111-4111-8111-111111111111';
let checks: Array<(may: boolean) => void>, saved: () => void;
beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'login');
  const session = { access_token: observedOwnerAccessToken('me', 'login'), expires_at: Math.floor(Date.now() / 1000) + 3600 };
  _setTestSupabase({ auth: { getSession: async () => ({ data: { session } }) } } as never);
  checks = [];
  global.fetch = jest.fn((url: string) => (String(url).endsWith('?check=share')
    ? new Promise((resolve) => { checks.push((may) => resolve(reply({ id: 'post-1', canShare: may, canRepost: may }))); })
    : String(url).endsWith('/destinations')
      ? new Promise((resolve) => { saved = () => resolve(reply({ referenceId: UUID, memoryId: UUID, highlightId: null })); })
      : Promise.resolve(reply({ memories: [], nextCursor: null })))) as unknown as typeof fetch;
  jest.mocked(router.push).mockClear(); jest.mocked(Clipboard.setStringAsync).mockClear();
  jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => {
  jest.mocked(Share.share).mockRestore(); jest.mocked(Alert.alert).mockRestore();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: realOS });
  global.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  _resetTestSupabase(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
});

const settle = async (step: () => unknown) => { await act(async () => { await step(); await new Promise((r) => setTimeout(r, 0)); }); };
const unfollow = () => unfollowUser('creator');
const titles = () => jest.mocked(Alert.alert).mock.calls.map(([title]) => title);
type Props = Partial<React.ComponentProps<typeof ShareSheet>>;
/** Press the row; the sheet closes, and `meanwhile` happens before the phone reports it gone. */
async function press(label: string, props: Props = { postId: 'post-1' }, meanwhile?: () => unknown) {
  const shared = jest.fn();
  const sheet = (visible: boolean) => <ShareSheet {...props as { postId: string }} visible={visible} onClose={jest.fn()} onShareSuccess={shared} />;
  const view = await render(sheet(true));
  await settle(() => { void fireEvent.press(view.getAllByText(label).at(-1)!); });
  await view.rerender(sheet(false));
  if (meanwhile) await settle(meanwhile);
  await settle(() => mockModal.mock.calls.at(-1)![0].onDismiss());
  return shared;
}
const rows: Array<[string, () => unknown[][]]> = [
  ['Share Post', () => jest.mocked(Share.share).mock.calls],
  ['Copy Link', () => jest.mocked(Clipboard.setStringAsync).mock.calls],
  ['Share to my profile', () => jest.mocked(router.push).mock.calls],
];

it.each(rows)('"%s" is still done when an unfollow is answered during the check, after a new one', async (label, done) => {
  const shared = await press(label);
  await settle(unfollow);
  await settle(() => checks[0](true));
  expect(done()).toEqual([]); // that answer may be from before the unfollow
  expect(checks).toHaveLength(2);
  await settle(() => checks[1](true));
  expect(done()).toHaveLength(1);
  expect(shared).toHaveBeenCalledTimes(label === 'Share to my profile' ? 0 : 1);
  expect(titles()).toEqual(label === 'Copy Link' ? ['Copied'] : []);
});

it.each(rows)('"%s" says so when the post may no longer be shared after the unfollow', async (label, done) => {
  await press(label);
  await settle(unfollow);
  await settle(() => checks[0](true));
  await settle(() => checks[1]?.(false));
  expect(done()).toEqual([]);
  expect(titles()).toEqual(['Sharing unavailable']);
});

it.each(rows)('"%s" ends without a word for somebody who signed in anew during the check', async (label, done) => {
  await press(label);
  await settle(() => emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('me', 'next login')));
  await settle(() => checks[0](true));
  expect(checks).toHaveLength(1);
  expect(done()).toEqual([]);
  expect(titles()).toEqual([]);
});

it.each([
  ['a post', { postId: 'post-1' }, 'Share Post', 1],
  ['another link', { canonicalLink: { url: 'https://api.test/event/1', title: 'Share event' } }, 'Share Link', 0],
] as Array<[string, Props, string, number]>)('an unfollow answered while the sheet goes down does not lose the share of %s', async (_what, props, label, asked) => {
  await press(label, props, unfollow);
  expect(checks).toHaveLength(asked);
  for (const answer of checks) await settle(() => answer(true));
  expect(Share.share).toHaveBeenCalledTimes(1);
  expect(titles()).toEqual([]);
});

it('a share that ends after an unfollow is still counted', async () => {
  let finish!: (result: { action: 'sharedAction' }) => void;
  jest.mocked(Share.share).mockReturnValue(new Promise((r) => { finish = r; }));
  const shared = await press('Share Post');
  await settle(() => checks[0](true));
  await settle(invalidateDiscoveryCaches);
  await settle(() => finish({ action: 'sharedAction' }));
  expect(shared.mock.calls).toEqual([['external']]);
});

/** Saves the post to a new Memory, up to the question of the server. */
async function saveToMemory() {
  const sheet = (visible: boolean) => <ShareSheet postId="post-1" visible={visible} onClose={jest.fn()} />;
  const view = await render(sheet(true));
  await settle(() => { void fireEvent.press(view.getByText('Add to Memories')); });
  await settle(() => { void fireEvent.changeText(view.getByLabelText('Memory name'), 'Cebu'); });
  await settle(() => { void fireEvent.press(view.getByRole('button', { name: 'Save post to Memory' })); });
  return () => view.rerender(sheet(false));
}

it('a completed save is told, and its Memory opens, when an unfollow is answered while the sheet goes down', async () => {
  const close = await saveToMemory();
  await settle(() => saved());
  await close();
  await settle(unfollow);
  await settle(() => mockModal.mock.calls.at(-1)![0].onDismiss());
  expect(titles()).toEqual(['Saved']);
  await settle(unfollow);
  await settle(() => jest.mocked(Alert.alert).mock.calls[0]![2]!.find((button) => button.text === 'Open Memory')!.onPress!());
  expect(router.push).toHaveBeenCalledWith(`/memory/${UUID}`);
});

it('a link that could not be copied is told under the title that every problem has', async () => {
  jest.mocked(Clipboard.setStringAsync).mockRejectedValueOnce(new Error('no clipboard'));
  await press('Copy Link');
  await settle(() => checks[0](true));
  expect(titles()).toEqual(['There was a problem']);
});
