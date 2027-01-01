/**
 * "Retry" of a picture that could not be loaded, inside a card that a screen reader reads as one.
 *
 * VoiceOver does not go into such a card, so the button on the picture was out of its reach. The card itself offers the
 * retry among its actions, and opening it stays the double tap.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

// Every picture is refused until a retry; then the same path signs it.
let mockReady = false;
const mockSources = {}; // one object: a new one for each drawing would draw without end
const mockEvict = jest.fn();
jest.mock('../../../services/mediaUrl.ts', () => ({
  ...jest.requireActual('../../../services/mediaUrl.ts'),
  hydrateMediaUrls: async () => ({}),
  useHydratedMedia: (uris: string[]) => ({
    resolved: Object.fromEntries(uris.map((uri) => [uri, mockReady ? 'https://example.invalid/picture.jpg' : null])), sources: mockSources, loading: false,
  }),
}));
jest.mock('../../../lib/batchSignMedia.ts', () => ({
  ...jest.requireActual('../../../lib/batchSignMedia.ts'), _evictBatchSignEntry: (...a: unknown[]) => mockEvict(...a),
}));
const mockPush = jest.fn();
// NOTE: intentionally exhaustive, the router needs a mounted navigation tree.
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: (...a: unknown[]) => mockPush(...a), replace: jest.fn() },
  useFocusEffect: (effect: () => void | (() => void)) => { const R = require('react'); R.useEffect(effect, [effect]); },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive, the real SessionContext starts auth work.
jest.mock('../../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'me' }) }));
// NOTE: intentionally exhaustive, the nav-bar collapse needs Reanimated internals.
jest.mock('../../../hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => jest.fn(), NavBarFiller: () => null }));
// NOTE: intentionally exhaustive, header chrome is not under test.
jest.mock('../AppHeader', () => ({ AppHeader: () => null }));
// NOTE: intentionally exhaustive, the player and the composer have their own tests.
jest.mock('../../StoryViewer.tsx', () => ({ StoryViewer: () => null }));
jest.mock('../../StoryComposer.tsx', () => ({ StoryComposer: () => null }));
const mockOpenStories = jest.fn();
jest.mock('../../../services/stories.ts', () => ({
  ...jest.requireActual('../../../services/stories.ts'),
  getStoriesFeed: async () => ({ ok: true, users: [] }),
  getMyStories: async () => { mockOpenStories(); return { ok: true, user: { userId: 'me', handle: 'me', name: 'Me', avatarUrl: null, hasUnviewed: false, stories: [
    { id: 's', owner_id: 'me', media_url: 'post-media/me/story.jpg', media_type: 'image/jpeg', expires_at: '2999-01-01T00:00:00Z', state: 'active', created_at: '2026-09-29T00:00:00Z' }] } }; },
}));
// NOTE: intentionally exhaustive, the only call that the page makes.
jest.mock('../../../services/featured.ts', () => ({ getFeaturedHub: async () => {
  const post = (id: string) => ({ id, postId: id, category: 'best_photo', categoryLabel: 'Best Photo', featuredAt: '2026-07-01T00:00:00Z', caption: null, thumbnailUrl: `post-media/u/${id}.jpg`, mediaType: 'image', author: { id: 'u', avatarUrl: null, username: 'ana', displayName: 'Ana' }, locationCity: 'Lisbon', locationCountry: null });
  return { ok: true, data: { groups: [{ category: 'best_photo', categoryLabel: 'Best Photo', posts: [post('p1')] }], thisWeeksWinners: [post('w1')], total: 1, isFallback: false } };
} }));
jest.mock('../../../services/collections', () => ({
  ...jest.requireActual('../../../services/collections'),
  readCollections: async () => ({ ok: true, data: [{ id: 'c-1', name: 'Food', coverUrl: 'post-media/me/cover.jpg', position: 0, isDefault: false, itemCount: 1, createdAt: '2026-01-01', updatedAt: '2026-01-01' }] }),
  getCollectionItems: async () => ({ ok: true, hasMore: false, nextCursor: null, items: [{ id: 'i-1', entityType: 'post', entityId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Sunset', coverUrl: 'post-media/u/item.jpg', savedAt: '2026-01-01' }] }),
  getMySavedPostIds: async () => ({ ok: true, postIds: ['p1'] }),
}));
jest.mock('../../../services/posts', () => ({
  ...jest.requireActual('../../../services/posts'),
  getPostById: async () => ({ ok: true, data: { id: 'p1', content: 'At the pier', imageUrl: 'post-media/u/p1.jpg', mediaUrl: 'post-media/u/p1.jpg', media: [{ url: 'post-media/u/p1.jpg', type: 'image' }], author: { id: 'u', handle: 'ana', name: 'Ana', avatarUrl: null } } }),
}));
const POST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
jest.mock('../../../services/postDestinations.ts', () => {
  const read = async () => ({ ok: true, data: { available: true, postId: 'p', author: '@ana', text: 'Hello', media: [{ type: 'image', uri: 'post-media/u/shared.jpg', thumbnailUri: null }] } });
  return {
    ...jest.requireActual('../../../services/postDestinations.ts'),
    capturePostDestinationOwner: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true, invalidate: () => {} }),
    readPostReference: read, readPostSharePreview: read,
  };
});
// NOTE: intentional stub, the recorder sends to the server.
jest.mock('../../../services/mediaInteractions.ts', () => ({ mediaSignalRecorder: jest.fn() }));

import FeaturedHubScreen from '../../../../app/featured.tsx';
import SavedScreen from '../../../../app/saved.tsx';
import StoriesRoute from '../../../../app/stories.tsx';
import { SavedPostsList } from '../../SavedPostsList.tsx';
import { PlaceLine } from '../../discovery/city/PlaceLine.tsx';
import { RoamExtraTile } from '../../media/RoamExtraTile.tsx';
import { PostSharePreview } from '../../PostReferenceCard.tsx';
import { AlbumRow } from '../../../features/memories/album.tsx';
import { POST_REFERENCE_MEDIA_TYPE } from '../../../services/postDestinations.ts';
import type { DiscoveryPlace } from '../../../services/discovery.ts';
import type { RoamExtra } from '../../media/roamWeave.ts';

const opened = jest.fn();
beforeEach(() => { mockReady = false; jest.clearAllMocks(); });

const retry = { nativeEvent: { actionName: 'retryImage' } };
type Card = Awaited<ReturnType<typeof screen.findByText>>;
/** The card that is read as one and holds these words. */
function cardOf(words: Card) {
  let at: Card | null = words;
  while (at && at.props.accessible !== true) at = at.parent as Card | null;
  if (!at) throw new Error('these words are in no card');
  return at;
}
async function offersRetry(card: () => Promise<Card>, pictures = 1) {
  expect(await screen.findAllByText('Retry')).toHaveLength(pictures);
  expect((await card()).props.accessibilityActions).toEqual([{ name: 'retryImage', label: 'Retry image' }]);
  mockReady = true;
  await fireEvent(await card(), 'accessibilityAction', retry);
  expect(mockEvict).toHaveBeenCalledTimes(1);
  expect((await card()).props.accessibilityActions ?? []).toHaveLength(0);
  expect(screen.queryAllByText('Retry')).toHaveLength(pictures - 1);
  expect(mockPush).not.toHaveBeenCalled();
  expect(opened).not.toHaveBeenCalled();
}

it('the first winner of the featured page', async () => {
  await render(<FeaturedHubScreen />);
  await offersRetry(() => screen.findByRole('button', { name: 'Featured post by Ana' }), 2);
});
it('a featured post', async () => {
  await render(<FeaturedHubScreen />);
  await offersRetry(() => screen.findByRole('button', { name: 'Post by Ana' }), 2);
});
it('a collection, and what is in it', async () => {
  await render(<SavedScreen />);
  const collection = async () => cardOf(await screen.findByText('Food'));
  await offersRetry(collection);
  mockReady = false; mockEvict.mockClear();
  await fireEvent.press(await collection());
  await offersRetry(() => screen.findByRole('link', { name: 'Sunset' }));
});
it('your own stories', async () => {
  await render(<StoriesRoute />);
  await offersRetry(() => screen.findByTestId('stories-mine'));
});
it('a saved post', async () => {
  await render(<SavedPostsList onBack={opened} />);
  await offersRetry(() => screen.findByTestId('saved-post-p1'));
});
it('a place in one line', async () => {
  await render(<PlaceLine place={{ id: 'x', name: 'Staircase bar', category: 'nightlife', headerImageUrl: 'post-media/u/place.jpg' } as unknown as DiscoveryPlace} onOpen={opened} />);
  await offersRetry(async () => screen.getByRole('button', { name: /^Staircase bar/ }));
});
it('a hidden gem among the posts', async () => {
  const gem = { kind: 'gem', key: 'gem:m1', gem: {
    id: 'm1', gemId: 'g1', caption: null, tags: [], creator: { id: 'c' }, media: [{ id: 'p', type: 'image', url: 'post-media/u/gem.jpg', thumbnailUrl: null, provenanceLabel: null }],
    location: { name: 'The quiet roof', city: 'Tokyo', canonicalPlaceId: 'place-1', placeType: 'view' },
  } } as unknown as RoamExtra;
  await render(<RoamExtraTile extra={gem} width={175} height={240} fontScale={1} now={0} near />);
  await offersRetry(async () => screen.getByTestId('roam-gem-m1'));
});
it('a memory whose cover is a shared post', async () => {
  await render(<AlbumRow title="Lisbon" cover={{ mediaUrl: `portava-post-reference:${POST}`, mediaType: POST_REFERENCE_MEDIA_TYPE }} onPress={opened} testID="row" />);
  await offersRetry(async () => screen.getByTestId('row'));
});
it('the small card of a post that is about to be shared, which is no button', async () => {
  await render(<PostSharePreview postcard target={{ legacyPostId: POST }} />);
  const card = () => screen.findByLabelText('Post by @ana: Hello');
  await offersRetry(card);
  expect((await card()).props).toMatchObject({ accessible: true, accessibilityState: { busy: false } });
  expect((await card()).props.accessibilityRole).toBeUndefined();
  expect(screen.queryByRole('button')).toBeNull();
});
