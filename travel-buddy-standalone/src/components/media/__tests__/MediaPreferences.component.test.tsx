import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { WatchFeed } from '../WatchFeed.tsx';
import { GemsFeed } from '../GemsFeed.tsx';
import { GridFeed } from '../GridFeed.tsx';
import { MediaStoreProvider, useMediaStore } from '../../../stores/mediaStore.ts';
import { _setTestFreshToken, _clearTestFreshToken } from '../../../services/mediaFeed.ts';
import { _setTestOwnerTokenProvider } from '../../../features/media/services/mediaActions.ts';
import { messagingOwnerToken } from '../../../services/messagingOwnerRequest.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';
import {
  disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession,
} from '../../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('../../../lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners,
    onAuthStateChange(listener: unknown) {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
// NOTE: Synthetic viewport, no native safe area provider is mounted.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
let mockToken: string;
jest.mock('../../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => mockToken,
}));
// NOTE: The actual menu, both feed readers, session store and interaction transport run here.
// Replace native cells with the same menu actions and a deterministic next-page event.
jest.mock('../WatchFeedList.tsx', () => {
  const { Pressable, View } = require('react-native');
  return { WatchFeedList: ({ items, onMore, onEndReached }: any) => <View>
    {items.map(({ id }: any) => <Pressable key={id} testID={id} onPress={() => onMore(id)} />)}
    <Pressable testID="end" onPress={() => { void onEndReached(); }} />
  </View> };
});
jest.mock('../GemsItemOverlay.tsx', () => {
  const { Pressable } = require('react-native');
  return { GemsItemOverlay: ({ item, onMore }: any) => <Pressable testID={item.id} onPress={() => onMore(item)} /> };
});
jest.mock('../GridTile.tsx', () => {
  const { View } = require('react-native');
  return { GridTile: ({ item }: any) => <View testID={item.id} /> };
});
jest.mock('../../../context/FeatureFlagsContext.tsx', () => ({ ...jest.requireActual('../../../context/FeatureFlagsContext.tsx'),
  useFeatureFlags: () => ({ isEnabled: (flag: string) => flag === 'MEDIA_FOLLOWING_ENABLED' }),
}));
jest.mock('../../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../../context/SessionContext.tsx'), useSession: () => ({ userId: 'viewer' }) }));
jest.mock('../../../hooks/useBottomInset.ts', () => ({ ...jest.requireActual('../../../hooks/useBottomInset.ts'), useLayoverAwareBottomInset: () => 0 }));
jest.mock('../GemsFilterBar.tsx', () => ({ ...jest.requireActual('../GemsFilterBar.tsx'), GemsFilterBar: () => null }));
jest.mock('../GridFilterBar.tsx', () => ({ ...jest.requireActual('../GridFilterBar.tsx'), GridFilterBar: () => null }));
jest.mock('../MediaCommentSheet.tsx', () => ({ ...jest.requireActual('../MediaCommentSheet.tsx'), MediaCommentSheet: () => null }));
jest.mock('../WhyThisSheet.tsx', () => ({ ...jest.requireActual('../WhyThisSheet.tsx'), WhyThisSheet: () => null }));

const base = process.env.EXPO_PUBLIC_API_BASE_URL;
const original = global.fetch;
const app = (mode: 'watch' | 'grid' | 'gems') => (
  <MediaStoreProvider>{mode === 'watch' ? <WatchFeed /> : mode === 'grid' ? <GridFeed /> : <GemsFeed />}</MediaStoreProvider>
);
type Pending = { url: URL; source?: string; reason?: string; finish: (body: object, status?: number) => void };
const reads: Pending[] = [];
const writes: Pending[] = [];
const saved = { ok: true, hidden: true, store: 'post_hides' };
const sessionOnly = { ok: true, hidden: false, store: 'none' };
const press = (id: string) => fireEvent.press(screen.getByTestId(id));
const option = (label: string) => fireEvent.press(screen.getByRole('button', { name: label }));
const respond = async (q: Pending, data: object, status?: number) => {
  await act(async () => { q.finish(data, status); });
};
async function page(i: number, ids: string[], nextCursor: string | null = null, extra: object = {}) {
  const read = reads[i]!;
  const gems = read.url.pathname.endsWith('gems-feed');
  await respond(read, {
    sessionId: read.url.searchParams.get('sessionId') ?? 'gem-session', nextCursor,
    items: ids.map(id => ({
      id, sourceType: gems ? 'gem' : 'post', gemId: gems ? id : null,
      media: [], mediaType: 'image', width: 200, height: 200,
      creator: { id: 'creator' }, stats: {}, location: null, viewerState: {}, linkedEntity: null,
    })),
    ...extra,
  });
}

beforeEach(() => {
  reads.length = writes.length = 0;
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.lab.test';
  setDiscoveryViewerFromSession('viewer');
  mockToken = seedObservedOwnerSession('viewer', 'one').access_token;
  _setTestFreshToken(mockToken);
  _setTestOwnerTokenProvider(messagingOwnerToken);
  global.fetch = jest.fn((input: string, init?: RequestInit) => new Promise<Response>(resolve => {
    const url = new URL(input, 'https://api.lab.test');
    const queue = init?.method === 'POST' ? writes : reads;
    queue.push({
      url, source: init?.body ? JSON.parse(String(init.body)).sourceType : undefined,
      reason: init?.body ? JSON.parse(String(init.body)).reason : undefined,
      finish: (body, status = 200) => resolve({
        status, ok: status === 200, url: url.href, redirected: false, json: async () => body,
      } as Response),
    });
  })) as unknown as typeof fetch;
});
afterEach(() => {
  _setTestOwnerTokenProvider(null);
  _clearTestFreshToken();
  global.fetch = original;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

it.each([['Hide', 'hide_from_feed'], ['Not interested', 'not_interested']])(
  'keeps %s with one checked post across both Watch tabs, a late page and Grid', async (label, reason) => {
    const view = await render(app('watch'));
    await page(0, ['shared', 'other']);
    await fireEvent.press(screen.getByText('Following'));
    await page(1, ['shared', 'kept'], 'more');
    await press('end');
    expect(reads[2]!.url.searchParams.get('cursor')).toBe('more');
    await press('shared');
    await option(label);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.url.pathname).toBe('/api/media/shared/report');
    expect(writes[0]!.reason).toBe(reason);
    expect(writes[0]!.source).toBe('post');
    expect(screen.getByText('Hiding post…')).toBeTruthy();
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    await respond(writes[0]!, saved);
    expect(screen.queryByTestId('shared')).toBeNull();
    expect(screen.getByTestId('kept')).toBeTruthy();
    await page(2, ['shared', 'next']);
    expect(screen.queryByTestId('shared')).toBeNull();
    expect(screen.getByTestId('next')).toBeTruthy();
    await fireEvent.press(screen.getByText('For You'));
    expect(screen.queryByTestId('shared')).toBeNull();
    expect(screen.getByTestId('other')).toBeTruthy();
    expect(reads).toHaveLength(3);
    await view.rerender(app('grid'));
    await page(3, ['shared', 'visible-grid']);
    expect(screen.queryByTestId('shared')).toBeNull();
    expect(screen.getByTestId('visible-grid')).toBeTruthy();
    await view.rerender(app('gems'));
    await page(4, ['shared']);
    expect(screen.getByTestId('shared')).toBeTruthy();
  },
);

it.each([[503, {}], [200, { ok: false }], [200, sessionOnly], [200, { ok: true }]] as const)(
  'requires a post receipt and leaves a retry on %i %j', async (status, body) => {
    await render(app('watch'));
    await page(0, ['post']);
    await press('post');
    await option('Hide');
    await respond(writes[0]!, body, status);
    expect(screen.getByText('Couldn’t hide this post. Try again.')).toBeTruthy();
    await option('Hide');
    await respond(writes[1]!, saved);
    expect(screen.queryByTestId('post')).toBeNull();
    expect(writes).toHaveLength(2);
  },
);

it('dismisses a Gem for this session only and never treats it as a hidden post', async () => {
  const view = await render(app('gems'));
  await page(0, ['shared', 'visible']);
  await press('shared');
  expect(screen.getByText('This hides the Gem for this session only.')).toBeTruthy();
  await option('Not interested');
  expect(writes[0]!.source).toBe('gem');
  await respond(writes[0]!, sessionOnly);
  expect(screen.queryByTestId('shared')).toBeNull();
  expect(screen.getByTestId('visible')).toBeTruthy();
  await view.rerender(app('watch'));
  await page(1, ['shared']);
  expect(screen.getByTestId('shared')).toBeTruthy();
  await view.rerender(app('gems'));
  await page(2, ['shared', 'visible']);
  expect(screen.queryByTestId('shared')).toBeNull();
  await act(async () => {
    const next = observedOwnerSession('viewer', 'two');
    mockToken = next.access_token;
    emitObservedAuthEvent('SIGNED_IN', next);
  });
  await page(3, ['shared']);
  expect(screen.getByTestId('shared')).toBeTruthy();
});

it('keeps the next Watch window reachable when the only video has been hidden', async () => {
  await render(app('watch'));
  await page(0, ['only'], 'watch-two');
  await press('only');
  await option('Hide');
  await respond(writes[0]!, saved);
  expect(screen.queryByRole('header', { name: 'Nothing here yet' })).toBeNull();
  await option('Show more videos');
  expect(reads[1]!.url.searchParams.get('cursor')).toBe('watch-two');
  expect(reads[1]!.url.searchParams.get('sessionId')).toBe(reads[0]!.url.searchParams.get('sessionId'));
  await respond(reads[1]!, {}, 503);
  await option('Retry');
  expect(reads[2]!.url.href).toBe(reads[1]!.url.href);
  await page(2, ['only', 'later']);
  expect(screen.queryByTestId('only')).toBeNull();
  expect(screen.getByTestId('later')).toBeTruthy();
});

it('continues a session-filtered Gem page without replaying the same cursor or revealing the dismissed Gem', async () => {
  await render(app('gems'));
  await page(0, ['only'], 'gems-two');
  await press('only');
  await option('Hide');
  await respond(writes[0]!, sessionOnly);
  expect(screen.queryByRole('header', { name: 'No gems here yet' })).toBeNull();
  await option('Show more Gems');
  expect(reads[1]!.url.searchParams.get('cursor')).toBe('gems-two');
  await page(1, ['only', 'next']);
  expect(screen.queryByTestId('only')).toBeNull();
  expect(screen.getByTestId('next')).toBeTruthy();
});

it.each(['post_hides', 'blocks', 'user_mutes', 'post_destination_references', 'profiles', 'wrong-session'])(
  'retires Watch and cached Following after an unverified %s page', async gate => {
    await render(app('watch'));
    await page(0, ['prior'], 'two');
    await fireEvent.press(screen.getByText('Following'));
    await page(1, ['retained']);
    await fireEvent.press(screen.getByText('For You'));
    await press('end');
    await page(2, ['candidate'], null, gate === 'wrong-session' ? { sessionId: 'stale' } : { failedSources: [gate] });
    expect(screen.queryByTestId('candidate')).toBeNull();
    expect(screen.queryByTestId('prior')).toBeNull();
    expect(screen.getByRole('header', { name: 'Something went wrong' })).toBeTruthy();
    await fireEvent.press(screen.getByText('Following'));
    expect(screen.queryByTestId('retained')).toBeNull();
    expect(reads).toHaveLength(4);
    await page(3, ['checked']);
    expect(screen.getByTestId('checked')).toBeTruthy();
  },
);

it('allows optional count failures and pauses after duplicate-only or failed Watch appends', async () => {
  await render(app('watch'));
  await page(0, ['first'], 'second', { failedSources: ['posts_comments', 'post_saves', 'rank_events'] });
  await press('end');
  await page(1, ['first'], 'third');
  await press('end');
  expect(reads).toHaveLength(2);
  await option('Show more videos');
  await respond(reads[2]!, {}, 503);
  await press('end');
  expect(reads).toHaveLength(3);
  expect(screen.getByTestId('first')).toBeTruthy();
  await option('Retry');
  expect(reads[2]!.url.href).toBe(reads[3]!.url.href);
  await page(3, ['first', 'second'], 'second');
  expect(screen.getByTestId('first')).toBeTruthy();
  expect(screen.getByTestId('second')).toBeTruthy();
  await option('Refresh videos');
  expect(reads[4]!.url.searchParams.has('cursor')).toBe(false);
  await page(4, ['fresh']);
  expect(screen.getByTestId('fresh')).toBeTruthy();
});

it('keeps a pending hide bound to its account through a sign-in change', async () => {
  await render(app('watch'));
  await page(0, ['post']);
  await press('post');
  await option('Hide');
  await act(async () => {
    const next = observedOwnerSession('second', 'two');
    mockToken = next.access_token;
    _setTestFreshToken(mockToken);
    emitObservedAuthEvent('SIGNED_IN', next);
    setDiscoveryViewerFromSession('second');
  });
  await page(reads.length - 1, ['post']);
  await respond(writes[0]!, saved);
  expect(screen.getByTestId('post')).toBeTruthy();
  expect(screen.queryByText('Couldn’t hide this post. Try again.')).toBeNull();
  expect(writes).toHaveLength(1);
});

it('a late confirmation keeps a newer menu open and removes only the original post', async () => {
  await render(app('watch'));
  await page(0, ['first', 'second']);
  await press('first');
  await option('Hide');
  await fireEvent.press(screen.getByLabelText('Close'));
  await press('second');
  await respond(writes[0]!, saved);
  expect(screen.queryByTestId('first')).toBeNull();
  expect(screen.getByRole('button', { name: 'Hide' })).toBeTruthy();
  await option('Hide');
  expect(writes[1]!.url.pathname).toBe('/api/media/second/report');
  await respond(writes[1]!, saved);
});

it('never sends a Gems read with a replacement account token', async () => {
  await render(app('gems'));
  await page(0, ['one'], 'two');
  await press('one');
  await option('Hide');
  await respond(writes[0]!, sessionOnly);
  mockToken = observedOwnerSession('other', 'two').access_token;
  await option('Show more Gems');
  expect(reads).toHaveLength(1);
});

it('does not present a failed Gem block check as an empty page', async () => {
  await render(app('gems'));
  await page(0, [], null, { failedSources: ['blocks'] });
  expect(screen.queryByRole('header', { name: 'No gems here yet' })).toBeNull();
  expect(screen.getByRole('header', { name: "Couldn't load gems" })).toBeTruthy();
  await option('Retry');
  await page(1, ['checked']);
  expect(screen.getByTestId('checked')).toBeTruthy();
});

it('retains the Gems session and cursor across retries, then resets a cyclic cursor', async () => {
  await render(app('gems'));
  await page(0, [], 'cursor');
  await option('Show more Gems');
  expect(reads[1]!.url.searchParams.get('sessionId')).toBe('gem-session');
  await respond(reads[1]!, {}, 503);
  await option('Retry');
  expect(reads[2]!.url.href).toEqual(reads[1]!.url.href);
  await page(2, [], 'cursor');
  await option('Refresh Gems');
  expect(reads[3]!.url.searchParams.has('cursor')).toBe(false);
  expect(reads[3]!.url.searchParams.has('sessionId')).toBe(false);
  await page(3, ['checked']);
  expect(screen.getByTestId('checked')).toBeTruthy();
});

it('does not give the next session the previous Gem category, selection or cursor', async () => {
  let store!: ReturnType<typeof useMediaStore>;
  function Probe() {
    store = useMediaStore();
    return null;
  }
  await render(<MediaStoreProvider><Probe /></MediaStoreProvider>);
  await act(async () => {
    store.setGemsModeState({ category: 'culture', areaMode: 'my_trip', activeItemId: 'seen', cursor: 'private' });
  });
  expect(store.getGemsModeState().cursor).toBe('private');
  await act(async () => {
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('viewer', 'replacement'));
  });
  expect(store.getGemsModeState()).toMatchObject({ areaMode: 'all', category: null, cursor: null, activeItemId: null });
  await act(async () => { store.setGemsModeState({ category: 'food' }); });
  expect(store.getGemsModeState()).toMatchObject({ areaMode: 'all', category: 'food', cursor: null, activeItemId: null });
});

it('returns a retry to the visible tab if a background Watch page loses access', async () => {
  await render(app('watch'));
  await page(0, ['first'], 'two');
  await press('end');
  await fireEvent.press(screen.getByText('Following'));
  await page(2, ['following']);
  await respond(reads[1]!, {}, 403);
  expect(screen.queryByTestId('following')).toBeNull();
  expect(screen.queryByRole('header', { name: 'No videos yet' })).toBeNull();
  await option('Retry');
  expect(reads[3]!.url.searchParams.get('feedType')).toBe('following');
  expect(reads[3]!.url.searchParams.has('cursor')).toBe(false);
  await page(3, ['current']);
  expect(screen.getByTestId('current')).toBeTruthy();
});
