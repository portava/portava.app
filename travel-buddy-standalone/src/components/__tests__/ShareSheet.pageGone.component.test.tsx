/**
 * Watch, the post page and the media viewer are built anew when an unfollow, block or mute is answered, together with the
 * share sheet in them. Another page takes the sheet out as soon as it closes. What the person pressed in the sheet has to
 * end in its action or in a word all the same.
 * The services and the key of the page are real; the network, the login SDK and the phone's own sheets are replaced.
 */
import React, { useState } from 'react';
import { Alert, Platform, Pressable, Share, Text, ToastAndroid } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ShareSheet } from '../ShareSheet.tsx';
import { StoryViewer } from '../StoryViewer.tsx';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../services/apiToken.ts';
import { unfollowUser } from '../../services/follows.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: as on an iPhone, a sheet that is taken out of the page never reports that it has gone down.
jest.mock('react-native', () => require('../../__fixtures__/modalDismissal.ts').withModalDismissal(jest.requireActual('react-native')));
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentionally exhaustive stubs — the native parts are asserted at their boundary.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me' }) }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
// NOTE: intentionally exhaustive stubs — what a story shows beside its caption takes no part here.
jest.mock('../ui/DisplayMediaImage.tsx', () => ({ AvatarImage: () => null, DisplayMediaImage: () => null }));
jest.mock('../ui/SharedVideoPlayer.tsx', () => ({ SharedVideoPlayer: () => null }));
jest.mock('../../features/capture-stamps/RecordingStamp.tsx', () => ({ RecordingStampBadge: () => null }));
jest.mock('../interaction/UserIdentityLink.tsx', () => ({ UserIdentityLink: ({ children }: any) => children }));
jest.mock('../../context/BlockedIdsContext.tsx', () => ({ ...jest.requireActual('../../context/BlockedIdsContext.tsx'), useBlockedIds: () => ({ blockedIds: new Set(), addBlock() {}, removeBlock() {} }) }));

const realFetch = global.fetch, realBase = process.env.EXPO_PUBLIC_API_BASE_URL, realOS = Platform.OS;
const UUID = '11111111-1111-4111-8111-111111111111';
const reply = (body: unknown, status = 200) => ({ ok: status < 300, status, json: async () => body }) as unknown as Response;
const kept = { referenceId: UUID, memoryId: UUID, highlightId: null };
type Save = { body: { operationId: string; title: string | null }; answer: (body: unknown, status?: number) => void };
let checks: Array<(may: boolean) => void>, saves: Save[];
beforeEach(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 'login');
  const session = { access_token: observedOwnerAccessToken('me', 'login'), expires_at: Math.floor(Date.now() / 1000) + 3600 };
  _setTestSupabase({ auth: { getSession: async () => ({ data: { session } }) } } as never);
  checks = []; saves = [];
  global.fetch = jest.fn((url: string, init?: RequestInit) => {
    if (String(url).endsWith('?check=share')) {
      const id = new URL(String(url)).pathname.split('/').at(-1);
      return new Promise((resolve) => { checks.push((may) => resolve(reply({ id, canShare: may, canRepost: may }))); });
    }
    if (String(url).endsWith('/destinations')) {
      return new Promise((resolve) => { saves.push({ body: JSON.parse(String(init!.body)), answer: (body, status) => resolve(reply(body, status)) }); });
    }
    return Promise.resolve(reply({ memories: [], nextCursor: null }));
  }) as unknown as typeof fetch;
  jest.mocked(router.push).mockClear(); jest.mocked(Clipboard.setStringAsync).mockClear();
  jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  jest.mocked(Share.share).mockRestore(); jest.mocked(Alert.alert).mockRestore();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: realOS });
  global.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  _resetTestSupabase(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
});

type Kind = 'the page is built anew' | 'the sheet is taken out when it closes' | 'the sheet stays';
const counted = jest.fn();
function Page({ kind, postId = 'post-1' }: { kind: Kind; postId?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <Pressable onPress={() => setOpen(true)}><Text>Open the sheet</Text></Pressable>
    {open || kind !== 'the sheet is taken out when it closes'
      ? <ShareSheet visible={open} postId={postId} onClose={() => setOpen(false)} onShareSuccess={counted} /> : null}
  </>;
}
function KeyedPage(props: React.ComponentProps<typeof Page>) { return <Page key={usePrivateSurfaceKey()} {...props} />; }
const pageOf = (kind: Kind, postId?: string) => (kind === 'the page is built anew' ? <KeyedPage kind={kind} postId={postId} /> : <Page kind={kind} postId={postId} />);

const settle = async (step: () => unknown = () => {}) => { await act(async () => { await step(); await new Promise((r) => setTimeout(r, 0)); }); };
/** Longer than a sheet needs to go down. */
const sheetDown = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 400)); }); };
const unfollow = () => settle(() => unfollowUser('creator'));
const tap = (label: string) => settle(() => { void fireEvent.press(screen.getAllByText(label).at(-1)!); });
const alerts = () => jest.mocked(Alert.alert).mock.calls.map(([title]) => title);
const openSheet = async () => { await settle(); await tap('Open the sheet'); };
async function press(label: string, kind: Kind) {
  counted.mockClear();
  await render(pageOf(kind));
  await openSheet();
  await tap(label);
}
const rows: Array<[string, () => unknown[][]]> = [
  ['Share Post', () => jest.mocked(Share.share).mock.calls],
  ['Copy Link', () => jest.mocked(Clipboard.setStringAsync).mock.calls],
  ['Share to my profile', () => jest.mocked(router.push).mock.calls],
];

describe.each(rows)('"%s"', (label, done) => {
  it.each(['the page is built anew', 'the sheet stays'] as Kind[])('is done after an unfollow during the check: %s', async (kind) => {
    await press(label, kind);
    expect(checks).toHaveLength(1);
    await unfollow();
    await settle(() => checks[0]!(true));
    expect(done()).toEqual([]); // that answer may be from before the unfollow
    await settle(() => checks[1]?.(true));
    expect(done()).toHaveLength(1);
    expect(counted).toHaveBeenCalledTimes(label === 'Share to my profile' ? 0 : 1);
    expect(alerts()).toEqual(label === 'Copy Link' ? ['Copied'] : []);
  });

  it('is told when the post may no longer be shared and the page was built anew', async () => {
    await press(label, 'the page is built anew');
    await unfollow();
    await settle(() => checks[0]!(true));
    await settle(() => checks[1]?.(false));
    expect(done()).toEqual([]);
    expect(alerts()).toEqual(['Sharing unavailable']);
  });

  it('is done in a page that takes the sheet out at once', async () => {
    await press(label, 'the sheet is taken out when it closes');
    await sheetDown();
    expect(checks).toHaveLength(1);
    await settle(() => checks[0]!(true));
    expect(done()).toHaveLength(1);
    expect(alerts()).toEqual(label === 'Copy Link' ? ['Copied'] : []);
  });

  it('ends without a word when the sheet was opened again in the new page', async () => {
    await press(label, 'the page is built anew');
    await unfollow();
    await tap('Open the sheet');
    await settle(() => checks[0]!(true));
    await settle(() => checks[1]?.(true));
    expect(done()).toEqual([]);
    expect(alerts()).toEqual([]);
  });

  it('ends without a word when the page shows another post', async () => {
    await press(label, 'the sheet stays');
    await settle(() => screen.rerender(pageOf('the sheet stays', 'post-2')));
    await settle(() => checks[0]!(true));
    expect(checks).toHaveLength(1);
    expect(done()).toEqual([]);
    expect(alerts()).toEqual([]);
  });

  it('ends without a word for another login', async () => {
    await press(label, 'the page is built anew');
    await settle(() => emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('me', 'next login')));
    await settle(() => checks[0]!(true));
    expect(checks).toHaveLength(1);
    expect(done()).toEqual([]);
    expect(alerts()).toEqual([]);
  });
});

describe.each(rows)('"%s", with the sheets of two posts on one page', (label, done) => {
  const open = (post: 0 | 1) => settle(() => { void fireEvent.press(screen.getAllByText('Open the sheet')[post]!); });
  const close = () => settle(() => { void fireEvent.press(screen.getByLabelText('Close share sheet')); });
  async function pressInFirst(kind: Kind) {
    await render(<>{pageOf(kind)}{pageOf(kind, 'post-2')}</>);
    await open(0);
    await tap(label);
  }

  it.each([['ios', false], ['ios', true], ['android', false], ['android', true]] as const)('is done although the sheet of the other post comes up during the check: %s, closed again: %s', async (os, closed) => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: os });
    if (!ToastAndroid.show) ToastAndroid.show = () => {};
    await pressInFirst('the sheet stays');
    await open(1);
    if (closed) await close();
    await settle(() => checks[0]!(true));
    expect(done()).toHaveLength(1);
    expect(JSON.stringify(done())).toContain('post-1');
    expect(alerts()).toEqual(label === 'Copy Link' && os === 'ios' ? ['Copied'] : []);
  });

  it('is told when the first post may not be shared', async () => {
    await pressInFirst('the sheet stays');
    await open(1);
    await settle(() => checks[0]!(false));
    expect(done()).toEqual([]);
    expect(alerts()).toEqual(['Sharing unavailable']);
  });

  it.each(['the sheet stays', 'the page is built anew'] as Kind[])('ends without a word when its own sheet comes up again, also with the other one after it: %s', async (kind) => {
    await pressInFirst(kind);
    if (kind === 'the page is built anew') await unfollow();
    await open(0);
    await close();
    await open(1);
    await settle(() => checks[0]!(true));
    await settle(() => checks[1]?.(true));
    expect(done()).toEqual([]);
    expect(alerts()).toEqual([]);
  });
});

it('Android does the same in a page that takes the sheet out at once', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  await press('Share Post', 'the sheet is taken out when it closes');
  await settle(() => checks[0]!(true));
  expect(Share.share).toHaveBeenCalledTimes(1);
});

// An iPhone gives no answer when an app was chosen in its share sheet and left again. The person is back in the app then.
describe('after a share sheet of the phone that never says that it has closed', () => {
  async function shareWithoutAnswer(page: React.ReactElement) {
    jest.mocked(Share.share).mockImplementation(() => new Promise(() => {}));
    await render(page);
    await openSheet();
    await tap('Share Post');
    await settle(() => checks[0]!(true));
    expect(Share.share).toHaveBeenCalledTimes(1);
  }

  it('the next share sheet copies and closes, also after an unfollow', async () => {
    await shareWithoutAnswer(pageOf('the sheet stays'));
    await openSheet();
    await unfollow();
    await tap('Copy Link');
    expect(screen.queryByText('Copy Link')).toBeNull();
    await settle(() => checks[1]?.(true));
    expect(Clipboard.setStringAsync).toHaveBeenCalledTimes(1);
    await openSheet();
    await unfollow();
    await settle(() => { void fireEvent.press(screen.getByLabelText('Close share sheet')); });
    expect(screen.queryByText('Copy Link')).toBeNull();
  });

  it('a story opens', async () => {
    const story = { id: 'one', owner_id: 'ana', media_url: 'https://x/one.jpg', media_type: 'image/jpeg', caption: 'caption one', visibility: 'public', close_friends_only: false, trip_id: null, expires_at: '2999-01-01T00:00:00Z', state: 'active', hide_viewer_list: false, created_at: '2026-12-26T00:00:00Z' };
    const feedUser = { userId: 'ana', handle: 'ana', name: 'Ana', avatarUrl: null, stories: [story], hasUnviewed: true } as React.ComponentProps<typeof StoryViewer>['feedUser'];
    function PageWithStory() {
      const [open, setOpen] = useState(false);
      return <>
        <Page kind="the sheet stays" />
        <Pressable onPress={() => setOpen(true)}><Text>Story of Ana</Text></Pressable>
        <StoryViewer visible={open} feedUser={feedUser} onClose={() => setOpen(false)} onStoryViewed={() => {}} />
      </>;
    }
    await shareWithoutAnswer(<PageWithStory />);
    await tap('Story of Ana');
    expect(screen.getByText('caption one')).toBeTruthy();
  });

  it('an unfollow builds the page anew', async () => {
    const built = jest.fn();
    function Counted() { React.useEffect(() => { built(); }, []); return <Page kind="the sheet stays" />; }
    function Keyed() { return <Counted key={usePrivateSurfaceKey()} />; }
    await shareWithoutAnswer(<Keyed />);
    expect(built).toHaveBeenCalledTimes(1);
    await unfollow();
    expect(built).toHaveBeenCalledTimes(2);
  });
});

/** Up to the question of the server whether the post can be saved. */
async function save(row = 'Add to Memories') {
  await tap(row);
  if (row === 'Add to Memories') await settle(() => fireEvent.changeText(screen.getByLabelText('Memory name'), 'Cebu'));
  await settle(() => { void fireEvent.press(screen.getByRole('button', { name: row === 'Add to Memories' ? 'Save post to Memory' : 'Publish Highlight' })); });
}

describe('a save that an unfollow overtakes', () => {
  it.each(['Add to Memories', 'Add to Highlights'])('%s: is told in a page that was built anew', async (row) => {
    await render(pageOf('the page is built anew'));
    await openSheet();
    await save(row);
    await unfollow();
    await settle(() => saves[0]!.answer(row === 'Add to Memories' ? kept : { referenceId: UUID, memoryId: null, highlightId: UUID }));
    await sheetDown();
    expect(alerts()).toEqual(['Saved']);
  });

  it('keeps the form with its words while the save is on its way, and closes when it is done', async () => {
    await render(pageOf('the sheet stays'));
    await openSheet();
    await save();
    await unfollow();
    expect(screen.getByLabelText('Memory name').props.value).toBe('Cebu');
    expect(screen.getByRole('button', { name: 'Save post to Memory' })).toBeBusy();
    await settle(() => saves[0]!.answer(kept));
    await sheetDown();
    expect(alerts()).toEqual(['Saved']);
    expect(screen.queryByLabelText('Memory name')).toBeNull();
  });

  it('keeps a name that is still being typed', async () => {
    await render(pageOf('the sheet stays'));
    await openSheet();
    await tap('Add to Memories');
    await settle(() => fireEvent.changeText(screen.getByLabelText('Memory name'), 'Ceb'));
    await unfollow();
    expect(screen.getByLabelText('Memory name').props.value).toBe('Ceb');
  });

  it.each([
    ['the page is built anew', 500, true],
    ['the sheet stays', 500, true],
    ['the page is built anew', 404, false],
  ] as Array<[Kind, number, boolean]>)('says that it failed, and a second try of the same is the same save: %s, %d', async (kind, status, same) => {
    await render(pageOf(kind));
    await openSheet();
    await save();
    await unfollow();
    await settle(() => saves[0]!.answer({ error: status === 404 ? 'not_found' : 'db_error', message: 'Your post could not be saved. Try again.' }, status));
    if (kind === 'the sheet stays') {
      expect(screen.getByText('Your post could not be saved. Try again.')).toBeTruthy();
      await settle(() => { void fireEvent.press(screen.getByRole('button', { name: 'Save post to Memory' })); });
    } else {
      expect(jest.mocked(Alert.alert).mock.calls).toEqual([['Save not confirmed','Your post could not be saved. Try again.']]);
      await openSheet();
      await save();
    }
    expect(saves).toHaveLength(2);
    expect(saves[1]!.body.title).toBe('Cebu');
    // "Not found" is final: nothing was saved, or what was saved is gone.
    expect(saves[1]!.body.operationId === saves[0]!.body.operationId).toBe(same);
  });

  it('is the same save when the person saves again before the first answer', async () => {
    await render(pageOf('the page is built anew'));
    await openSheet();
    await save();
    await unfollow();
    await openSheet();
    await save();
    expect(saves[1]!.body).toEqual(saves[0]!.body);
  });

  describe('two tries of the same on their way', () => {
    async function twoTries(kind: Kind) {
      await render(pageOf(kind));
      await openSheet();
      await save();
      await unfollow();
      await openSheet();
      await save();
      expect(saves).toHaveLength(2);
    }
    const down = (n: number, status: number) => settle(() => saves[n]!.answer(status === 404 ? { error: 'not_found', message: 'Not found' } : {}, status));

    it.each([503, 404])('a failure (%d) of the first after "Saved" is not told', async (status) => {
      await twoTries('the page is built anew');
      await settle(() => saves[1]!.answer(kept));
      await sheetDown();
      await down(0, status);
      expect(alerts()).toEqual(['Saved']);
    });

    it.each([503, 404])('a failure (%d) of the second after "Saved" is not told, and its form goes', async (status) => {
      await twoTries('the page is built anew');
      await settle(() => saves[0]!.answer(kept));
      expect(alerts()).toEqual(['Saved']);
      await down(1, status);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByLabelText('Memory name')).toBeNull();
      expect(alerts()).toEqual(['Saved']);
    });

    it('a failure before the answer of the other is told, and "Saved" after it', async () => {
      await twoTries('the page is built anew');
      await down(0, 503);
      await settle(() => saves[1]!.answer(kept));
      await sheetDown();
      expect(alerts()).toEqual(['Save not confirmed', 'Saved']);
    });
  });

  it('is another save half an hour later: a Highlight of then is over', async () => {
    const start = Date.now(), clock = jest.spyOn(Date, 'now');
    try {
      await render(pageOf('the page is built anew'));
      for (const minutes of [0, 29, 31]) {
        clock.mockReturnValue(start + minutes * 60_000);
        await openSheet();
        await save('Add to Highlights');
        await unfollow();
        await settle(() => saves.at(-1)!.answer({}, 503));
      }
      const [one, two, three] = saves.map(({ body }) => body.operationId);
      expect([two === one, three === one]).toEqual([true, false]);
    } finally { clock.mockRestore(); }
  });

  it('is told once also when the person closed the sheet meanwhile', async () => {
    await render(pageOf('the sheet stays'));
    await openSheet();
    await save('Add to Highlights');
    await settle(() => { void fireEvent.press(screen.getByLabelText('Close share sheet')); });
    expect(screen.queryByText('Share to Highlights')).toBeNull();
    await settle(() => saves[0]!.answer({ referenceId: UUID, memoryId: null, highlightId: UUID }));
    await sheetDown();
    expect(alerts()).toEqual(['Saved']);
  });

  it('is another save once the first is confirmed, and for another post', async () => {
    await render(pageOf('the page is built anew'));
    await openSheet();
    await save();
    await settle(() => saves[0]!.answer(kept));
    await sheetDown();
    await openSheet();
    await save();
    await unfollow();
    await settle(() => screen.rerender(pageOf('the page is built anew', 'post-2')));
    await openSheet();
    await save();
    expect(new Set(saves.map(({ body }) => body.operationId)).size).toBe(3);
  });

  it('is not told to somebody who signed in anew', async () => {
    await render(pageOf('the page is built anew'));
    await openSheet();
    await save();
    await settle(() => emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('me', 'next login')));
    await settle(() => saves[0]!.answer(kept));
    await sheetDown();
    expect(alerts()).toEqual([]);
  });
});
