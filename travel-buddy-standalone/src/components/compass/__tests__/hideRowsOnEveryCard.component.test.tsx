/**
 * "Hide this category" and "Mute #topic" where the page Compass Preferences says they are: a pick of Compass,
 * a place of a Discovery tab, a post on the Wall, a gem and a video. A tap takes the card off the list at once.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { HideCardMenu } from '../HideCardMenu.tsx';
import { CompassFeedbackMenu } from '../CompassFeedbackMenu.tsx';
import { DiscoveryCategoryTab } from '../../discovery/DiscoveryCategoryTab.tsx';
import { WallFeed } from '../../../features/wall/components/WallFeed.tsx';
import { WatchFeed } from '../../media/WatchFeed.tsx';
import { GemsFeed } from '../../media/GemsFeed.tsx';
import { _resetHiddenChoices, fromCompass, hideChoice } from '../../../services/hiddenChoices.ts';
import { patchCompassPreferences } from '../../../services/compass.ts';
import { mapServerFeedItem } from '../../../services/mediaFeed.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'), patchCompassPreferences: jest.fn(), postCompassAnalyticsEvent: jest.fn(),
}));
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true }),
}));
jest.mock('../../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../../context/SessionContext.tsx'), useSession: () => ({ userId: 'me', isAuthed: true }) }));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() }, useFocusEffect: jest.fn(), useIsFocused: () => true }));
jest.mock('../../../hooks/useIsOnScreen.ts', () => ({ ...jest.requireActual('../../../hooks/useIsOnScreen.ts'), useIsOnScreen: () => () => true }));
const mockPlaces = jest.fn();
jest.mock('../../../services/discovery.ts', () => ({ ...jest.requireActual('../../../services/discovery.ts'), getDiscoveryPlaces: () => mockPlaces(), getCachedDiscoveryPlaces: () => null }));
// NOTE: intentional stubs. The lists hand their items on; the players, maps and requests behind them are not under test.
jest.mock('../../discovery/DiscoveryMapView.tsx', () => ({ DiscoveryMapView: () => null }));
let mockWatch: Record<string, unknown> = {}, mockGems: unknown[] = [], mockMenu: Record<string, any> = {}, mockShown: string[] = [], mockMore: (id: string) => void = () => {};
// NOTE: intentional stub, as said above.
jest.mock('../../../hooks/useWatchFeed.ts', () => ({ useWatchFeed: () => mockWatch }));
// NOTE: intentional stub, as said above.
jest.mock('../../media/WatchFeedList.tsx', () => ({ WatchFeedList: (p: any) => { mockShown = p.items.map((one: any) => one.id); mockMore = p.onMore; return null; } }));
// NOTE: intentional stub, as said above.
jest.mock('../../../hooks/useGemsFeed.ts', () => ({ useGemsFeed: () => ({ items: mockGems, loading: false, loadingMore: false, error: null, hasMore: false, refresh: () => {}, loadMore: () => {} }) }));
// NOTE: intentional stub, as said above.
jest.mock('../../media/GemsItemOverlay.tsx', () => ({ GemsItemOverlay: (p: any) => { const { Text: T } = require('react-native'); return <T onPress={() => p.onMore(p.item)}>{p.item.id}</T>; } }));
// NOTE: intentional stub, as said above.
jest.mock('../../media/GemsFilterBar.tsx', () => ({ GemsFilterBar: () => null }));
// NOTE: intentional stub, as said above.
jest.mock('../../media/MediaMoreMenu.tsx', () => ({ MediaMoreMenu: (p: any) => { mockMenu = p; return null; } }));
// NOTE: intentional stub, as said above.
jest.mock('../../../features/wall/components/objects/SocialPostWallItem.tsx', () => ({
  SocialPostWallItem: ({ projection }: any) => { const { SocialActionRow } = require('../../../features/wall/components/objects/wallItemShared.tsx'), { Text: T } = require('react-native'); return <><T>{projection.text}</T><SocialActionRow projection={projection} /></>; },
}));

const save = patchCompassPreferences as jest.Mock;
const sent = () => save.mock.calls.at(-1)?.[0].list_changes;
beforeEach(() => { setDiscoveryViewerFromSession('me'); _resetHiddenChoices(); save.mockReset().mockResolvedValue({ ok: true }); mockShown = []; mockMenu = {}; });

it('a card without a category or a topic has no button', async () => {
  const view = await render(<HideCardMenu card={{ category: 'place', topics: [] }} />);
  expect(screen.queryByRole('button')).toBeNull();
  await view.rerender(<HideCardMenu card={{ category: 'food' }} />);
  expect(screen.getByRole('button', { name: 'Hide category or mute topic' })).toBeTruthy();
});

it('a post picked by Compass: the category of the post and its hashtags, not "post"', async () => {
  const pick = { id: 'p', type: 'post', category: 'post', feedback: { category: 'Food', hashtags: ['romafood'] } };
  await render(<CompassFeedbackMenu recommendationId="p" itemType="post" category="post" hideable={fromCompass(pick)} />);
  await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
  expect(screen.getByText('Hide this category (food)')).toBeTruthy();
  expect(screen.getByText('Mute #romafood')).toBeTruthy();
  expect(fromCompass({ type: 'buddy', category: 'x', feedback: { category: 'nightlife', hashtags: [] } })).toEqual({});
  expect(fromCompass({ type: 'event', category: 'Culture' })).toEqual({ category: 'Culture', topics: undefined }); // an older server
});

it('a place in a Discovery tab: both rows, and the tab says why it is empty', async () => {
  const place = (id: string, tags: string[]) => ({ id, name: id, category: 'nightlife', type: null, description: null, distanceKm: null, lat: null, lng: null, tags, address: null, website: null, phone: null, openingHours: null, rating: null, isOpenNow: null });
  mockPlaces.mockResolvedValue({ ok: true, data: { places: [place('Neon', ['karaoke', 'osm:node/1']), place('Quiet', [])], total: 2 } });
  await render(<DiscoveryCategoryTab category="nightlife" destination="Rome" onSelectPlace={jest.fn()} onAddToPlan={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Hide or mute from Neon' }));
  await fireEvent.press(screen.getByText('Mute #karaoke'));
  await waitFor(() => expect(screen.queryByText('Neon')).toBeNull());
  expect(sent()).toEqual({ muted_hashtags: { add: ['karaoke'] } });
  await fireEvent.press(screen.getByRole('button', { name: 'Hide or mute from Quiet' }));
  await fireEvent.press(screen.getByText('Hide this category (nightlife)'));
  expect(await screen.findByText('You hid these places')).toBeTruthy();
  expect(sent()).toEqual({ hidden_categories: { add: ['nightlife'] } });
});

it('a post on the Wall: both rows, and only the posts that carry them', async () => {
  const post = (id: string, feedback?: object) => ({ projectionId: id, canonicalObjectId: id, objectType: 'social_post', text: id, publishedAt: '2026-12-01T00:00:00Z', visibility: 'public', actions: [], ...(feedback ? { feedback } : {}) });
  const items = [post('one', { category: 'food', hashtags: ['pasta'] }), post('two', { category: null, hashtags: [] }), post('mine')] as any;
  await render(<WallFeed items={items} mode="for_you" loading={false} refreshing={false} loadingMore={false} caughtUp={false} onEndReached={() => {}} onRefresh={() => {}} />);
  expect(screen.getAllByRole('button', { name: 'Hide category or mute topic' })).toHaveLength(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Hide category or mute topic' }));
  expect(screen.getByText('Mute #pasta')).toBeTruthy();
  await fireEvent.press(screen.getByText('Hide this category (food)'));
  await waitFor(() => expect(screen.queryByText('one')).toBeNull());
  expect(screen.getByText('two')).toBeTruthy();
});

it('a video: what the server says about it, and nothing on one of Following', async () => {
  const raw = (id: string, feedback?: object) => ({ id, media: [], creator: { id: 'c' }, viewerState: {}, stats: {}, tags: [], location: null, linkedEntity: null, caption: '#pasta', ...(feedback ? { feedback } : {}) });
  const items = [raw('v1', { category: 'food', hashtags: ['pasta'] }), raw('v2')].map((one) => mapServerFeedItem(one as any));
  mockWatch = { feedType: 'for_you', setFeedType: jest.fn(), items, loading: false, error: null, activeIndex: 0, setActiveIndex: jest.fn(), loadFeed: jest.fn(), loadMore: jest.fn(), setItemCommentCount: jest.fn() };
  await render(<WatchFeed />);
  await act(async () => { mockMore('v1'); });
  expect(mockMenu.hideable).toEqual({ category: 'food', topics: ['pasta'] });
  await act(async () => { await hideChoice('topic', 'pasta'); });
  expect(mockShown).toEqual(['v2']);
});

it('a gem: its category and its tags; one\'s own stays', async () => {
  const gem = (id: string, creator: string) => ({ id, tags: ['quiet'], creator: { id: creator }, location: { placeType: 'viewpoint' }, viewerState: {}, stats: {}, media: [] });
  mockGems = [gem('g1', 'c'), gem('g2', 'me')];
  await render(<GemsFeed nearMeEnabled={false} />);
  await fireEvent.press(screen.getByText('g1'));
  expect(mockMenu.hideable).toEqual({ category: 'viewpoint', topics: ['quiet'] });
  await act(async () => { await hideChoice('category', 'viewpoint'); });
  expect(screen.queryByText('g1')).toBeNull();
  expect(screen.getByText('g2')).toBeTruthy();
});

it('nobody can hide "events": that would be every event', async () => {
  await render(<HideCardMenu card={{ category: 'events' }} />);
  expect(screen.queryByRole('button')).toBeNull();
});

it('the button is 44 by 44 by itself: a hitSlop alone was 32 on a postcard', async () => {
  await render(<HideCardMenu card={{ category: 'food' }} style={{ margin: -8 }} face={{ width: 28 }} />);
  const style = StyleSheet.flatten(screen.getByRole('button').props.style);
  expect([style.width, style.height]).toEqual([44, 44]);
});

it('the menu of a pick scrolls and stays on the screen: with these rows it is longer than a small phone', async () => {
  await render(<CompassFeedbackMenu recommendationId="p" itemType="post" category="post" hideable={{ category: 'food', topics: ['pasta'] }} />);
  await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
  let up = screen.getByText('Mute #pasta').parent, scrolls = false, limited = false;
  for (; up; up = up.parent) {
    if (up.type === 'RCTScrollView') scrolls = true;
    if (StyleSheet.flatten(up.props?.style)?.maxHeight) limited = true;
  }
  expect({ scrolls, limited }).toEqual({ scrolls: true, limited: true });
});
